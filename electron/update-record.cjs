"use strict";
/**
 * FRIDAY - the one shared record and lock of every way the FRIDAY folder gets updated. Stdlib only, no Electron, so the
 * app (electron/), the CMD scripts (scripts/update-root.cjs, scripts/build-pipeline.cjs, scripts/doctor.cjs) and the
 * tests load the same file.
 *
 * Three ways change the folder, in any order: the app's own update (release installer or source archive), `npm run
 * update:root` from CMD, and the assistant's own change to its files (then a rebuild and a reinstall). They share:
 *
 *  - `<root>/system/update-record.json`: ONE atomic JSON (schemaVersion, sourceCommit, branch, builtCommit, buildId,
 *    version, installerSha256, installerPath, updatedAt, updatedBy 'in-app' | 'cmd' | 'self' | 'build', localChanges,
 *    history of the last 10). A missing or corrupt record is rebuilt from nothing and is never fatal; a record that
 *    cannot be written never stops an update.
 *  - `<root>/system/update.lock`: created exclusively, holds pid, start time, who and a heartbeat. A lock whose process
 *    is gone or whose heartbeat is older than ten minutes is taken over, so two update paths never run together and a
 *    crash never blocks the next update for good. A folder that cannot hold a lock at all (read-only) runs unlocked,
 *    as before. The build does not take this lock (`npm run update:root:build` already holds it); it only writes the record.
 *  - `build-info.json`: what a build was made from (commit, dirty flag, build id, version, installer sha256), written
 *    by the build next to the installer and inside the packaged resources, read by `staleBuild`.
 *
 * Both files are state, never source: .gitignore lists them, update-root.cjs leaves them out of the data it guards, and
 * install/uninstall never delete them (docs/FRIDAY_STORAGE_CONTRACT.md).
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");

const SCHEMA_VERSION = 1;
const HISTORY_MAX = 10;
const WHO = Object.freeze(["in-app", "cmd", "self", "build"]);
const HEARTBEAT_STALE_MS = 10 * 60 * 1000;
const HEARTBEAT_EVERY_MS = 30 * 1000;
/** A lock file that exists but cannot be read is a crash between create and write only after this long. */
const UNREADABLE_GRACE_MS = 5 * 1000;
/** A lock handed to Setup stays held while the launcher lives, and at most this long. */
const HANDOFF_MAX_MS = 15 * 60 * 1000;
const BUILD_INFO_NAME = "build-info.json";

const recordFile = (root) => path.join(root, "system", "update-record.json");
const lockFile = (root) => path.join(root, "system", "update.lock");

/** The files of this module that live in `<root>/system/` (the data guard of update-root.cjs skips them). */
const STATE_FILE_PATTERN = /^system\/update(-record\.json|-archive\.json|\.lock)(\..*)?$/;

/** The atomic writer is scripts/atomic-json.cjs: from the checkout beside this file, from resources/ when packed. */
function atomic() {
  return require("./release-engine-loader.cjs").load({
    inArchive: path.resolve(__dirname, "..", "scripts", "atomic-json.cjs"),
    beside: () => require("./resource-paths.cjs").resolveResourceFile("scripts/atomic-json.cjs"),
  });
}

const text = (v) => (typeof v === "string" ? v : "");
const list = (v) =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string" && x).slice(0, 500) : [];

function normalizeEntry(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    updatedAt: text(r.updatedAt),
    updatedBy: WHO.includes(r.updatedBy) ? r.updatedBy : "",
    sourceCommit: text(r.sourceCommit),
    branch: text(r.branch),
    builtCommit: text(r.builtCommit),
    buildId: text(r.buildId),
    version: text(r.version),
    /** The version an update handed over to Setup (or the Portable file) is installing: cleared when the next start settles it. */
    pendingVersion: text(r.pendingVersion),
    installerSha256: text(r.installerSha256),
    installerPath: text(r.installerPath),
    localChanges: list(r.localChanges),
    /** Commands an applied update still needs (npm ci, npm run setup:python); the next build clears them. */
    pendingSetup: list(r.pendingSetup),
  };
}

/** Any parsed value becomes a whole record: wrong types are dropped, history is cut to its last ten. */
function normalizeRecord(raw) {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const history = (Array.isArray(r.history) ? r.history : [])
    .filter((e) => e && typeof e === "object")
    .map(normalizeEntry)
    .slice(-HISTORY_MAX);
  return { schemaVersion: SCHEMA_VERSION, ...normalizeEntry(r), history };
}

/** The record, rebuilt from nothing when it is missing or corrupt. Never throws. */
function readRecord(root) {
  try {
    return normalizeRecord(atomic().readJsonSafe(recordFile(root), null));
  } catch {
    return normalizeRecord(null);
  }
}

/**
 * Merges `patch` into the record (only the keys it names change), appends one history entry and keeps the last ten.
 * Returns { ok, record } or { ok:false, error }; never throws, so a record that cannot be written never stops an update.
 */
function recordUpdate(root, patch = {}, { now = () => new Date() } = {}) {
  try {
    if (!root || !fs.existsSync(root)) return { ok: false, error: "no FRIDAY folder" };
    let saved = null;
    atomic().updateJson(
      recordFile(root),
      (current) => {
        const base = normalizeRecord(current);
        const given = patch && typeof patch === "object" ? patch : {};
        const merged = normalizeEntry({ ...base, ...given, updatedAt: now().toISOString() });
        const next = {
          ...base,
          ...merged,
          history: [...base.history, merged].slice(-HISTORY_MAX),
        };
        saved = next;
        return next;
      },
      { fallback: () => normalizeRecord(null) },
    );
    return { ok: true, record: saved };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

/**
 * Settles a handed-over version once the next start knows how it ended. `installed` true: the pending version becomes the
 * recorded `version` (the one truth the CLI, the app and the EXE all read). False (failed, refused, rolled back): the
 * pending version is dropped and `version` stays what it was. Writes nothing when no version is pending. Never throws.
 */
function settlePending(root, { installed, version = "" } = {}, options = {}) {
  try {
    const current = readRecord(root);
    if (!current.pendingVersion) return { ok: true, settled: false };
    const patch = { pendingVersion: "" };
    // "auto": decided by the running version (a start that had no pending state of its own, e.g. a CMD hand-over).
    const same = (a, b) => String(a).replace(/^v/i, "") === String(b).replace(/^v/i, "");
    if (installed === "auto") installed = same(version, current.pendingVersion);
    if (installed) patch.version = text(version) || current.pendingVersion;
    const done = recordUpdate(root, patch, options);
    return { ...done, settled: Boolean(done.ok), installed: Boolean(installed) };
  } catch (error) {
    return { ok: false, settled: false, error: String((error && error.message) || error) };
  }
}

/* ----------------------------------------------------------------- the lock -- */

const held = new Map(); // root -> token, so a nested call in this process is refused, not deadlocked

/** One key per folder however it is spelled: a differently cased or slashed path on Windows is the same lock. */
const heldKey = (root) =>
  process.platform === "win32"
    ? path.resolve(String(root)).toLowerCase()
    : path.resolve(String(root));

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function readLock(file) {
  try {
    const holder = JSON.parse(fs.readFileSync(file, "utf8"));
    return holder && typeof holder === "object" ? holder : null;
  } catch {
    return null;
  }
}

/** Why a lock may be taken over, or "" when its holder is alive and recent. */
function staleReason(holder, file, { now, alive }) {
  if (!holder || !Number.isInteger(holder.pid)) {
    try {
      return now() - fs.statSync(file).mtimeMs > UNREADABLE_GRACE_MS ? "unreadable lock" : "";
    } catch {
      return "";
    }
  }
  // A pid means something only on the PC that wrote it: a folder shared or synced from another PC is judged by its heartbeat.
  const local = !holder.host || holder.host === os.hostname();
  // The app that took the lock quit on purpose so Setup can replace it: the lock now belongs to the launcher that runs
  // Setup, and is held while that process lives (for at most fifteen minutes), whatever the app's own pid says.
  const handoff = holder.handoff;
  if (handoff && Number.isInteger(handoff.pid)) {
    const within = now() - (Number(handoff.startedAt) || 0) < HANDOFF_MAX_MS;
    const live = local ? alive(handoff.pid) : true;
    return within && live ? "" : "the hand-over to Setup finished or expired";
  }
  if (local && !alive(holder.pid)) return "its process is gone";
  const beat = Number(holder.heartbeatAt) || Number(holder.startedAt) || 0;
  if (now() - beat > HEARTBEAT_STALE_MS) return "no heartbeat for ten minutes";
  return "";
}

function describeHolder(holder) {
  if (!holder) return "another update";
  const by = text(holder.who) || "another update";
  return `${by} (process ${holder.pid})`;
}

/**
 * Removes the lock that was judged stale, and only that one. The takeovers of all processes pass through one short-lived
 * guard file, and inside it the lock is read again: a lock somebody else made fresh meanwhile (a different token) is
 * never touched, so a live holder is never knocked out. A guard left by a crashed takeover is cleared after 30 seconds.
 * Returns false when another takeover holds the guard (the caller tries again).
 */
function takeOver(file, judged) {
  const guard = `${file}.takeover`;
  try {
    fs.closeSync(fs.openSync(guard, "wx"));
  } catch (error) {
    if (error && error.code === "EEXIST") {
      try {
        if (Date.now() - fs.statSync(guard).mtimeMs > 30 * 1000) fs.rmSync(guard, { force: true });
      } catch {
        /* the other takeover just finished */
      }
    }
    return false;
  }
  try {
    const current = readLock(file);
    const sameLock = (!current && !judged) || (current && judged && current.token === judged.token);
    if (sameLock) fs.rmSync(file, { force: true });
  } catch {
    /* a lock that cannot be removed is judged again by the next call */
  } finally {
    try {
      fs.rmSync(guard, { force: true });
    } catch {
      /* cleared after 30 seconds by the next takeover */
    }
  }
  return true;
}

/** Open errors that mean "busy right now" on Windows, not "this folder cannot hold a lock". */
const TRANSIENT_OPEN = new Set(["EPERM", "EACCES", "EBUSY"]);

/** True when a throwaway file can be made in `dir`: the folder is writable, so a refused lock open was contention. */
function folderWritable(dir) {
  const probe = path.join(
    dir,
    `.update-probe-${process.pid}-${crypto.randomBytes(4).toString("hex")}`,
  );
  try {
    fs.closeSync(fs.openSync(probe, "wx"));
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** A few milliseconds of rest between two tries while another takeover is busy. */
function rest(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* no wait available: the next try follows at once */
  }
}

/**
 * Takes the update lock of `root` for `who`. Returns
 *  { ok:true, release(), touch(), unlocked } - held (`unlocked` when this folder cannot hold a lock, as before), or
 *  { ok:false, holder, reason, message } - another live update owns it.
 * `release()` is idempotent and removes only a lock this call made; `touch()` refreshes the heartbeat (a timer does it
 * every 30 s while the process is free; a long blocking call should touch before and after it).
 */
function acquireUpdateLock(
  root,
  who,
  { now = Date.now, alive = pidAlive, heartbeat = true, open = fs.openSync } = {},
) {
  const file = lockFile(root);
  if (held.has(heldKey(root))) {
    const holder = readLock(file);
    return {
      ok: false,
      holder,
      reason: "in this process",
      message: `Another FRIDAY update is running: ${describeHolder(holder)}. Wait for it to finish.`,
    };
  }
  const token = crypto.randomBytes(8).toString("hex");
  const body = (stamp) =>
    `${JSON.stringify({ pid: process.pid, who, token, host: os.hostname(), startedAt: started, heartbeatAt: stamp })}\n`;
  const started = now();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    return unlockedHandle();
  }
  let lastTransient = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    let fd;
    try {
      fd = open(file, "wx");
    } catch (error) {
      if (error && TRANSIENT_OPEN.has(error.code)) {
        /* Windows answers EPERM/EACCES/EBUSY while a lock that was just removed is still open in another process
           (delete pending), and while antivirus or an indexer holds it. That is a lock in flux, never a free one. */
        lastTransient = true;
        rest(15);
        continue;
      }
      lastTransient = false;
      if (!error || error.code !== "EEXIST") return unlockedHandle(); // cannot lock here: as before
      const holder = readLock(file);
      const reason = staleReason(holder, file, { now, alive });
      if (!reason) {
        return {
          ok: false,
          holder,
          reason: "held",
          message: `Another FRIDAY update is running: ${describeHolder(holder)}. Wait for it to finish; if it died, this lock clears itself in ten minutes.`,
        };
      }
      if (!takeOver(file, holder)) rest(15);
      continue;
    }
    try {
      fs.writeSync(fd, body(now()));
    } finally {
      fs.closeSync(fd);
    }
    return makeHandle(token);
  }
  if (lastTransient && folderWritable(path.dirname(file))) {
    return {
      ok: false,
      holder: readLock(file),
      reason: "contended",
      message: "Another FRIDAY update just started. Wait for it to finish.",
    };
  }
  if (lastTransient) return unlockedHandle(); // a folder nobody can write to holds no lock, as before
  return {
    ok: false,
    holder: readLock(file),
    reason: "contended",
    message: "Another FRIDAY update just started. Wait for it to finish.",
  };

  function unlockedHandle() {
    return { ok: true, unlocked: true, release() {}, touch() {} };
  }

  function makeHandle(mine) {
    held.set(heldKey(root), mine);
    const touch = () => {
      const current = readLock(file);
      if (!current || current.token !== mine) return false;
      try {
        atomic().atomicWriteText(file, body(now()));
        return true;
      } catch {
        return false;
      }
    };
    const timer = heartbeat ? setInterval(touch, HEARTBEAT_EVERY_MS) : null;
    if (timer && timer.unref) timer.unref();
    let released = false;
    return {
      ok: true,
      unlocked: false,
      token: mine,
      touch,
      /**
       * `keep` leaves the file in place (the app quits for an installer right after this). With `handoff`
       * ({ pid, file }) the lock is rewritten to belong to that launcher process, so a second updater stays out for
       * the whole Setup run and not only until this app exits.
       */
      release({ keep = false, handoff = null } = {}) {
        if (released) return;
        released = true;
        if (timer) clearInterval(timer);
        held.delete(heldKey(root));
        if (keep) {
          if (handoff && Number.isInteger(handoff.pid)) {
            try {
              const current = readLock(file) || {};
              atomic().atomicWriteText(
                file,
                `${JSON.stringify({
                  ...current,
                  token: mine,
                  heartbeatAt: now(),
                  handoff: { pid: handoff.pid, file: text(handoff.file), startedAt: now() },
                })}\n`,
              );
            } catch {
              /* the lock stays as it was: it is then judged by the app's own pid, as before */
            }
          }
          return;
        }
        const current = readLock(file);
        if (current && current.token !== mine) return; // never remove another holder's lock
        try {
          fs.rmSync(file, { force: true });
        } catch {
          /* a stale lock is taken over */
        }
      },
    };
  }
}

/**
 * Ends the hand-over of a lock once the new version came up (or Setup was refused): removes the lock only when it is a
 * hand-over lock, never one a live updater holds. Returns true when a lock was removed.
 */
function clearHandoff(root) {
  const file = lockFile(root);
  const holder = readLock(file);
  if (!holder || !holder.handoff) return false;
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** What the lock says right now, for the status panel: { held, who, pid, since, handoff } (never throws). */
function lockStatus(root, { now = Date.now, alive = pidAlive } = {}) {
  const file = lockFile(root);
  const holder = readLock(file);
  if (!holder) return { held: false };
  const stale = staleReason(holder, file, { now, alive });
  return stale
    ? { held: false, stale, who: text(holder.who) }
    : {
        held: true,
        who: text(holder.who) || "another update",
        pid: holder.pid,
        since: Number(holder.startedAt) || 0,
        handoff: Boolean(holder.handoff),
      };
}

/**
 * Runs `fn(lock)` while holding the lock. A busy lock returns { busy:true, message, holder } and runs nothing.
 * `keepWhen(result)` true leaves the lock file in place after `fn` (an installer is about to replace this process).
 */
async function withUpdateLock(root, who, fn, options = {}) {
  const lock = acquireUpdateLock(root, who, options);
  if (!lock.ok) return { busy: true, message: lock.message, holder: lock.holder };
  let result;
  try {
    result = await fn(lock);
    return result;
  } finally {
    const keep = Boolean(options.keepWhen && options.keepWhen(result));
    lock.release({ keep, handoff: keep && options.handoffOf ? options.handoffOf(result) : null });
  }
}

/* ---------------------------------------------------------------------- git -- */

const GIT_ARGS = ["-c", "core.longpaths=true", "-c", "core.quotepath=off"];

const HEX_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

const readText = (file) => {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

/** The git directory of a checkout: `.git` itself, or the folder a worktree's `.git` file (`gitdir: ...`) names. */
function gitDirOf(root) {
  const dotGit = path.join(root, ".git");
  const stat = fs.statSync(dotGit);
  if (stat.isDirectory()) return dotGit;
  const match = /^gitdir:\s*(.+)$/m.exec(readText(dotGit));
  return match ? path.resolve(root, match[1].trim()) : "";
}

/** The commit a ref names: its loose file first, then packed-refs, in the worktree's git dir and the shared one. */
function resolveRef(dirs, ref) {
  for (const dir of dirs) {
    const loose = readText(path.join(dir, ...ref.split("/")));
    if (HEX_ID.test(loose)) return loose;
  }
  for (const dir of dirs) {
    for (const line of readText(path.join(dir, "packed-refs")).split(/\r?\n/)) {
      const [id, name] = line.split(" ");
      if (name === ref && HEX_ID.test(id)) return id;
    }
  }
  return "";
}

/**
 * { commit, branch } of HEAD read from the files in .git, with no process spawned: the app's main loop and every
 * caller that only needs the head use this. Handles a branch (loose or packed ref), a detached HEAD (branch ""), a
 * worktree (`.git` is a file; refs live in the common dir) and no checkout at all (both empty).
 */
function readHead(root) {
  const empty = { commit: "", branch: "" };
  try {
    if (!root) return empty;
    const gitDir = gitDirOf(root);
    if (!gitDir) return empty;
    const common = readText(path.join(gitDir, "commondir"));
    const dirs = common ? [gitDir, path.resolve(gitDir, common)] : [gitDir];
    const head = readText(path.join(gitDir, "HEAD"));
    const symbolic = /^ref:\s*(\S+)$/.exec(head);
    if (!symbolic) return HEX_ID.test(head) ? { commit: head, branch: "" } : empty;
    const commit = resolveRef(dirs, symbolic[1]);
    if (!commit) return empty;
    return { commit, branch: symbolic[1].replace(/^refs\/heads\//, "") };
  } catch {
    return empty;
  }
}

/** Tracked paths that differ from HEAD (at most 500), without blocking the app's main thread. [] when git fails. */
function gitChangedAsync(root, timeout = 15000) {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        [...GIT_ARGS, "diff", "--name-only", "--no-renames", "HEAD"],
        {
          cwd: root,
          timeout,
          windowsHide: true,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
        },
        (error, stdout) =>
          resolve(
            error
              ? []
              : String(stdout || "")
                  .split("\n")
                  .map((n) => n.trim())
                  .filter(Boolean)
                  .slice(0, 500),
          ),
      );
    } catch {
      resolve([]);
    }
  });
}

/** { commit, branch, changed } or all empty when there is no checkout. The head is read from files, the list by git. */
async function gitStateAsync(root) {
  const head = readHead(root);
  if (!head.commit) return { commit: "", branch: "", changed: [] };
  return { ...head, changed: await gitChangedAsync(root) };
}

/* --------------------------------------------------------------- build info -- */

const stampOf = (date) =>
  date
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replace(/[-:]/g, "");

/**
 * What a build is made from. `buildId` is the short commit plus the UTC time, so two builds of the same version are told
 * apart; the version number is never touched. `installerSha256` is null until the installer exists. `git` is the
 * { commit, branch, changed } the caller measured; without it the head is read from files and nothing counts as changed
 * (scripts/update-git.cjs measures the changed list for the build).
 */
function makeBuildInfo({
  root,
  version = "",
  installerSha256 = null,
  now = () => new Date(),
  git = { ...readHead(root), changed: [] },
  packages = packagesShipped(root),
} = {}) {
  const at = now();
  const short = git.commit ? git.commit.slice(0, 12) : "nogit";
  return {
    schemaVersion: SCHEMA_VERSION,
    commit: git.commit,
    branch: git.branch,
    // Only when the commit is the one a downloaded archive carried (the record or the baseline), never for a git checkout.
    ...(git.source === "archive" ? { source: "archive" } : {}),
    dirty: git.changed.length > 0,
    dirtyFiles: git.changed.length,
    buildId: `${short}-${stampOf(at)}`,
    version: String(version || ""),
    builtAt: at.toISOString(),
    installerSha256: installerSha256 || null,
    packages,
  };
}

/**
 * Which npm packages a build ships: the SHA-256 of package-lock.json, the Electron release it names, when the newest
 * versions were last checked and who moved them (`setup` or `update`, from the setup ledger). Empty strings where a file is
 * missing or unreadable; never throws.
 */
function packagesShipped(root) {
  const out = { lockSha256: "", electron: "", newestChecked: "", by: "" };
  if (!root) return out;
  try {
    const bytes = fs.readFileSync(path.join(root, "package-lock.json"));
    out.lockSha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const lock = JSON.parse(bytes.toString("utf8"));
    out.electron = text(((lock.packages || {})["node_modules/electron"] || {}).version);
  } catch {
    /* the keys stay empty */
  }
  try {
    const ledger = JSON.parse(
      fs.readFileSync(path.join(root, "runtime", "setup-ledger.json"), "utf8"),
    );
    const item = (ledger.items || {})["npm-direct-deps"] || {};
    out.newestChecked = text(item.checkedAt);
    out.by = item.by === "update" || item.by === "setup" ? item.by : "";
  } catch {
    /* the keys stay empty */
  }
  return out;
}

function writeBuildInfo(file, info) {
  atomic().atomicWriteJson(file, info);
  return file;
}

/** The first readable build-info.json of `files`, as an object with a commit and a build id; null otherwise. */
function readBuildInfo(...files) {
  for (const file of files.flat()) {
    try {
      const info = JSON.parse(fs.readFileSync(file, "utf8"));
      if (info && typeof info === "object" && text(info.buildId)) return info;
    } catch {
      /* try the next place */
    }
  }
  return null;
}

/* --------------------------------------------------------------- stale build -- */

const same = (a, b) => {
  const x = String(a || "").toLowerCase();
  const y = String(b || "").toLowerCase();
  const n = Math.min(x.length, y.length);
  return n >= 7 && x.slice(0, n) === y.slice(0, n);
};

/**
 * Is the build older than this folder? Pure when `head`, `built` and `record` are given; otherwise they are read from
 * `root` (git HEAD, release/build-info.json, the record).
 *   head      the folder's commit: `head`, else git HEAD, else the record's sourceCommit
 *   built     the commit that was built: `installed` (the packaged build-info), else `built`, else
 *             `<root>/release/build-info.json`, else the record's builtCommit
 * Returns { state: 'current' | 'stale' | 'unknown', head, built, buildId, dirtyBuild, reason }.
 * Only an equal pair is 'current' and only a known, different pair is 'stale'; anything missing is 'unknown'.
 */
function staleBuild({ root, head, installed, built, record } = {}) {
  const rec = record || (root ? readRecord(root) : normalizeRecord(null));
  const info =
    installed ||
    built ||
    (root ? readBuildInfo(path.join(root, "release", BUILD_INFO_NAME)) : null) ||
    null;
  const builtCommit = text(info && info.commit) || text(rec.builtCommit);
  const buildId = text(info && info.buildId) || text(rec.buildId);
  const headCommit = text(head) || (root ? readHead(root).commit : "") || text(rec.sourceCommit);
  const out = (state, reason) => ({
    state,
    head: headCommit,
    built: builtCommit,
    buildId,
    dirtyBuild: Boolean(info && info.dirty),
    reason,
  });
  if (list(rec.pendingSetup).length) {
    return out("stale", `an update changed the packages: ${list(rec.pendingSetup).join(", ")}`);
  }
  if (!builtCommit) return out("unknown", "no build is recorded for this folder");
  if (!headCommit) return out("unknown", "the folder's commit is not known");
  if (same(builtCommit, headCommit)) return out("current", "the build is from this commit");
  return out("stale", "this folder has a newer commit than the build");
}

/** The sentence the closing, Doctor and the log use; "" unless the build is older than the folder. */
const STALE_LINE =
  "Your installed FRIDAY is older than this folder: run npm run build:win, then the Setup EXE";
function staleLine(args) {
  return staleBuild(args).state === "stale" ? STALE_LINE : "";
}

/**
 * One line for the app's start-up log (no UI): the packaged build, the folder's commit and what that means. "" when the
 * packaged build carries no build-info (an older build). Never throws.
 */
async function startupNote({ root, resourcesDir }) {
  try {
    const installed = readBuildInfo(path.join(resourcesDir || "", BUILD_INFO_NAME));
    if (!installed) return "";
    const head = readHead(root).commit;
    const verdict = staleBuild({ root, head, installed, record: readRecord(root) });
    const short = (c) => String(c || "").slice(0, 7) || "unknown";
    return `build ${installed.buildId} (commit ${short(installed.commit)}${installed.dirty ? ", local edits" : ""}); folder at ${short(verdict.head)}: ${
      verdict.state === "stale" ? STALE_LINE : verdict.state
    }`;
  } catch {
    return "";
  }
}

module.exports = {
  SCHEMA_VERSION,
  HISTORY_MAX,
  WHO,
  HEARTBEAT_STALE_MS,
  HEARTBEAT_EVERY_MS,
  BUILD_INFO_NAME,
  STALE_LINE,
  STATE_FILE_PATTERN,
  recordFile,
  lockFile,
  normalizeRecord,
  readRecord,
  recordUpdate,
  settlePending,
  acquireUpdateLock,
  withUpdateLock,
  clearHandoff,
  lockStatus,
  HANDOFF_MAX_MS,
  readHead,
  gitChangedAsync,
  gitStateAsync,
  makeBuildInfo,
  writeBuildInfo,
  readBuildInfo,
  staleBuild,
  staleLine,
  startupNote,
};
