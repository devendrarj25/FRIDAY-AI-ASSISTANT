// FRIDAY · built-in capability sync (boot step after an update).
//
// The build writes resources/builtins.json (scripts/builtins-manifest.cjs): the
// exact set of agents, skills, tools, modules, plugins and workflow templates
// this release ships. Built-ins stay pristine in the program folder and are read
// in place; the owner's layer is the workspace trees plus one record,
// config/capabilities.json (schema 2). This module reconciles that record with
// a new release. It reads user files and writes ONLY config/ files (the record
// and a snapshot of the shipped ids); it never writes into a user tree.
//
//   1. Same shipped manifest as last time: stop (fast path, no scan).
//   2. Statuses (builtin, custom, overridden, forked-stale, identical, removed)
//      come from capabilities.list(), the one place that applies precedence.
//   3. An id shipped last release and not now gets a removedBuiltins tombstone;
//      files are left alone. A tombstone is dropped when the id ships again.
//   4. A toggle for an id that exists neither as a built-in nor in the workspace
//      (an item that is missing from the scan this boot) moves to the
//      prunedToggles tombstone map and comes back with the item; a toggle is
//      never lost.
//   5. The record is written first; the shipped-ids snapshot only after the
//      record succeeded, and the fast path needs both to match, so an
//      interrupted sync simply runs again.
//
// FRIDAY_BUILTINS_SYNC=0 switches the whole step off (default on).
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { drain, runSliced } = require("./slice.cjs");
const { shippedIdOf } = require("./friday-contract.cjs");

const SNAPSHOT_FILE = path.join("config", "builtins-last.json");
const STATE_FILE = path.join("config", "capabilities.json");
const MANIFEST_NAME = "builtins.json";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/**
 * ONE ignore list for every hash of an item folder (this file, the build
 * generator scripts/builtins-manifest.cjs and the installer's extraResources
 * filters): runtime caches and OS droppings are never part of an item, so a
 * module that ran once does not turn "identical" into "overridden", and the
 * CMD build and CI write the same builtins.json bytes. Names compare lowercase.
 */
const IGNORED_NAMES = [
  "__pycache__",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  "node_modules",
  ".git",
  "thumbs.db",
  "desktop.ini",
  ".ds_store",
  ".gitkeep",
];
const IGNORED_SUFFIXES = [".pyc"];
const isIgnored = (name) => {
  const lower = String(name).toLowerCase();
  return IGNORED_NAMES.includes(lower) || IGNORED_SUFFIXES.some((end) => lower.endsWith(end));
};

/** Text hashes the same with CRLF or LF; the same rule as scripts/builtins-manifest.cjs. */
function bufferHash(data) {
  if (data.subarray(0, 8000).includes(0)) return sha256(data);
  return sha256(Buffer.from(data.toString("latin1").replace(/\r\n/g, "\n"), "latin1"));
}

const CHUNK_BYTES = 1024 * 1024;

/** Reads until the buffer is full or the file ends; returns the bytes read. */
function fill(fd, buffer) {
  let total = 0;
  while (total < buffer.length) {
    const got = fs.readSync(fd, buffer, total, buffer.length - total, null);
    if (!got) break;
    total += got;
  }
  return total;
}

/**
 * The same digest as `bufferHash(fs.readFileSync(file))`; a file over 1 MB is read in 1 MB
 * chunks, so a very large file never has to fit in memory (a whole-file read throws past about 2 GB). A CR that ends a
 * chunk waits for the next one, so CRLF is folded to LF across a chunk boundary too.
 *
 * Like every `*Steps` function below it is a generator: it yields between chunks, files and folders, so `drain` runs
 * it in place and `runSliced` runs it in short slices (see slice.cjs). One body serves both.
 */
function* fileHashSteps(file) {
  if (fs.statSync(file).size <= CHUNK_BYTES) return bufferHash(fs.readFileSync(file));
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    let got = fill(fd, buffer);
    const hash = crypto.createHash("sha256");
    if (buffer.subarray(0, Math.min(got, 8000)).includes(0)) {
      while (got) {
        hash.update(buffer.subarray(0, got));
        yield;
        got = fill(fd, buffer);
      }
      return hash.digest("hex");
    }
    let carry = "";
    while (got) {
      let chunk = carry + buffer.toString("latin1", 0, got);
      carry = chunk.endsWith("\r") ? "\r" : "";
      if (carry) chunk = chunk.slice(0, -1);
      hash.update(Buffer.from(chunk.replace(/\r\n/g, "\n"), "latin1"));
      yield;
      got = fill(fd, buffer);
    }
    if (carry) hash.update(Buffer.from(carry, "latin1"));
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

function* collect(dir, rel, out, override) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (isIgnored(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* collect(full, name, out, override);
    else if (entry.isFile()) {
      out.push([name, yield* fileHashOf(full, override)]);
      yield;
    }
  }
}

/** One file's hash; `override.file` is hashed from `override.text` instead of the disk. */
function* fileHashOf(file, override) {
  if (override && path.resolve(file) === path.resolve(override.file))
    return bufferHash(Buffer.from(override.text));
  return yield* fileHashSteps(file);
}

/**
 * SHA-256 of the sorted "relpath\0filehash\n" lines of an item folder (a flat manifest is one
 * file). THE one recipe for an item: the importer's release-content hash uses it too.
 * `override: { file, text }` hashes that one file as `text` (the manifest as it was before its
 * own hash field was written, since a stored hash cannot contain itself).
 */
function* itemHashSteps(target, { override = null } = {}) {
  const files = [];
  if (fs.statSync(target).isDirectory()) yield* collect(target, "", files, override);
  else files.push([path.basename(target), yield* fileHashOf(target, override)]);
  files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256(files.map(([rel, hash]) => `${rel}\0${hash}\n`).join(""));
}

const itemHash = (target, options) => drain(itemHashSteps(target, options));

/** Most bytes, and most files, list() will read to compare one shadowing copy with the shipped item. */
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const MAX_HASH_FILES = 5000;
const MAX_CACHED_ITEMS = 4000;
const hashCache = new Map();

/**
 * A digest of the item's sorted `relative name, size, modified time` lines, read without opening
 * a file; `null` over the byte or file cap. A rename inside the item changes it even when sizes
 * and times stay the same.
 */
function* stampSteps(target, maxBytes, maxFiles) {
  const rows = [];
  let bytes = 0;
  const take = (file, rel) => {
    const stat = fs.statSync(file);
    rows.push(`${rel}\0${stat.size}\0${stat.mtimeMs}`);
    bytes += stat.size;
    return bytes <= maxBytes && rows.length <= maxFiles;
  };
  const walk = function* (dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isIgnored(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!(yield* walk(full, name))) return false;
      } else if (entry.isFile()) {
        if (!take(full, name)) return false;
        yield;
      }
    }
    return true;
  };
  const whole = fs.statSync(target).isDirectory()
    ? yield* walk(target, "")
    : take(target, path.basename(target));
  return whole ? `${rows.length}:${bytes}:${sha256(rows.sort().join("\n"))}` : null;
}

/** The stamp of an item (names, sizes, modified times), or null over the caps: the same one means the same files. */
const itemStamp = (target) => drain(stampSteps(target, MAX_HASH_BYTES, MAX_HASH_FILES));

/**
 * The hash capabilities.list() compares with the shipped item, or `null` when it cannot be
 * had (a locked or vanished file, an item over the byte or file cap). `null` always means "not
 * identical", so one bad file never breaks a listing. Cached by path and the stamp of the item
 * (its file names, sizes and modified times), so an unchanged copy is read once.
 */
function* shadowHashSteps(target, { maxBytes = MAX_HASH_BYTES, maxFiles = MAX_HASH_FILES } = {}) {
  try {
    const stamp = yield* stampSteps(target, maxBytes, maxFiles);
    if (stamp === null) return null;
    const key = `${stamp}:${maxBytes}:${maxFiles}`;
    const hit = hashCache.get(target);
    if (hit && hit.key === key) return hit.hash;
    const hash = yield* itemHashSteps(target);
    if (hashCache.size >= MAX_CACHED_ITEMS) hashCache.clear();
    hashCache.set(target, { key, hash });
    return hash;
  } catch {
    hashCache.delete(target);
    return null;
  }
}

const shadowHash = (target, options) => drain(shadowHashSteps(target, options));

function parseManifest(bytes) {
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || parsed.schema !== 1 || typeof parsed.trees !== "object" || !parsed.trees)
    return null;
  const byId = new Map();
  for (const list of Object.values(parsed.trees))
    for (const entry of Array.isArray(list) ? list : [])
      if (entry && typeof entry.id === "string") byId.set(entry.id.toLowerCase(), entry);
  return { release: String(parsed.release || ""), byId };
}

const cache = new Map();

/**
 * The shipped manifest of one program folder: `{ ok, release, sha256, byId }` or `{ ok: false,
 * reason }`. Cached by size and modified time, so capabilities.list() stays cheap.
 */
function readBuiltins(appRoot) {
  if (!appRoot) return { ok: false, reason: "no-root" };
  const file = path.join(appRoot, MANIFEST_NAME);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    cache.delete(file);
    return { ok: false, reason: "no-manifest" };
  }
  const key = `${stat.size}:${stat.mtimeMs}`;
  const hit = cache.get(file);
  if (hit && hit.key === key) return hit.value;
  let value;
  try {
    const bytes = fs.readFileSync(file);
    const parsed = parseManifest(bytes);
    value = parsed
      ? { ok: true, ...parsed, sha256: sha256(bytes) }
      : { ok: false, reason: "unreadable" };
  } catch {
    value = { ok: false, reason: "unreadable" };
  }
  cache.set(file, { key, value });
  return value;
}

function emptyReport(roots) {
  return {
    ...(roots ? { roots } : {}),
    ok: true,
    skipped: null,
    fast: false,
    release: "",
    counts: null,
    removed: [],
    pruned: [],
  };
}

function readSnapshot(workspaceRoot) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(workspaceRoot, SNAPSHOT_FILE), "utf8"));
    return {
      ids: Array.isArray(parsed?.ids) ? parsed.ids.map(String) : [],
      sha256: typeof parsed?.sha256 === "string" ? parsed.sha256 : "",
    };
  } catch {
    return { ids: [], sha256: "" };
  }
}

/** Most tombstoned toggles kept; the oldest go first. */
const MAX_PRUNED_TOGGLES = 2000;

/** Counts shown in Doctor: shipped items, user copies that win, and copies behind a newer release. */
function countRows(items, shipped) {
  let overridden = 0;
  let stale = 0;
  for (const item of items) {
    if (item.status === "overridden" || item.status === "forked-stale") overridden += 1;
    if (item.status === "forked-stale" || item.staleOverride) stale += 1;
  }
  return { builtins: shipped, overridden, stale };
}

/**
 * The cheap first half of a sync: the switches, the shipped manifest, the record and the snapshot are read, and the
 * fast path is decided. `{ done }` is a finished report (skipped, or the fast path); `{ ctx }` is what the second half
 * needs. Never throws.
 */
function prepare({ appRoot, workspaceRoot, env, capabilities }, report) {
  const skip = (reason) => ({ done: { ...report, skipped: reason } });
  if (String(env.FRIDAY_BUILTINS_SYNC ?? "1").trim() === "0") return skip("disabled");
  if (!appRoot || !workspaceRoot) return skip("no-root");
  const built = readBuiltins(appRoot);
  if (!built.ok) return skip(built.reason);
  const caps = capabilities || require("./capabilities.cjs");
  const current = caps.readStateFile(workspaceRoot);
  if (current.exists && !current.readable) return skip("unreadable-state");
  if (Number(current.value.schema) > caps.STATE_SCHEMA) return skip("newer-schema");
  const snapshot = readSnapshot(workspaceRoot);
  const last = current.value.lastBuiltins;
  // Fast path: the record AND the snapshot both belong to this shipped manifest.
  if (last && last.sha256 === built.sha256 && snapshot.sha256 === built.sha256)
    return { done: { ...report, fast: true, release: built.release, counts: last.counts || null } };
  return { ctx: { appRoot, workspaceRoot, built, caps, snapshot } };
}

/** The second half: the guarded read-modify-write of the record, then the snapshot. */
function reconcile({ appRoot, workspaceRoot, built, caps, snapshot }, report, now) {
  const failed = (release, failedFile) => ({
    ...report,
    ok: false,
    skipped: "write-failed",
    release,
    failedFile,
    error: `could not write ${failedFile}`,
  });
  // The whole reconcile runs inside editState: one guarded read-modify-write of the record,
  // so a damaged file with no backup or a record from a newer FRIDAY is never rebuilt.
  let counts = null;
  const ids = [...built.byId.keys()].sort();
  const edited = caps.editState(
    workspaceRoot,
    (value) => {
      const state = caps.upgradeState(value);
      const removedBuiltins = { ...state.removedBuiltins };
      for (const id of snapshot.ids) {
        const key = id.toLowerCase();
        // One that only moved out of the owner's folders ships as before, under its new id; one of his own never shipped.
        const moved = built.byId.has(shippedIdOf(key));
        if (moved || require("./legacy-items.cjs").isOnlyHis(key)) delete removedBuiltins[key];
        else if (!built.byId.has(key) && !removedBuiltins[key]) {
          removedBuiltins[key] = { since: built.release };
          report.removed.push(key);
        }
      }
      for (const key of built.byId.keys()) delete removedBuiltins[key];
      state.removedBuiltins = removedBuiltins;

      // Statuses read the record, so list against the tombstones this run just wrote.
      const listing = caps.list({ appRoot, workspaceRoot, state });
      // Old single-tool switches move to the toolkit actions they now point at, before any
      // switch is judged missing; a toolkit action's own switch counts as present.
      if (typeof caps.migrateToolToggles === "function") caps.migrateToolToggles(state, listing);
      const present =
        typeof caps.toggleIds === "function"
          ? caps.toggleIds(listing)
          : new Set(listing.items.map((item) => item.id.toLowerCase()));
      const exists = (key) => present.has(key.toLowerCase()) || built.byId.has(key.toLowerCase());
      const notAToggle = (key) => caps.RESERVED_KEYS.has(key) || caps.NOT_AN_ID.has(key);
      // A toggle is never lost: one for an item missing from this scan waits in prunedToggles
      // and is given back (unless the owner set a newer one) when the item returns. A reserved
      // key is never a toggle, parked or restored.
      const parked = { ...(state.prunedToggles || {}) };
      for (const key of Object.keys(parked)) {
        if (notAToggle(key)) {
          delete parked[key];
          continue;
        }
        if (typeof parked[key] !== "boolean" || !exists(key)) continue;
        if (typeof state[key] !== "boolean") state[key] = parked[key];
        delete parked[key];
      }
      for (const key of Object.keys(state)) {
        if (notAToggle(key) || typeof state[key] !== "boolean" || exists(key)) continue;
        parked[key] = state[key];
        delete state[key];
        report.pruned.push(key);
      }
      const parkedKeys = Object.keys(parked);
      for (const key of parkedKeys.slice(0, Math.max(0, parkedKeys.length - MAX_PRUNED_TOGGLES)))
        delete parked[key];
      if (Object.keys(parked).length) state.prunedToggles = parked;
      else delete state.prunedToggles;

      counts = countRows(listing.items, built.byId.size);
      state.lastBuiltins = { release: built.release, sha256: built.sha256, counts };
      return state;
    },
    { write: caps.writeState },
  );
  // The record first: only after it is safe does the snapshot move on. A failure on either
  // leaves the fast path closed, so the next boot runs the sync again.
  if (!edited.ok) return failed(built.release, STATE_FILE);
  const next = { schema: 1, release: built.release, sha256: built.sha256, at: now(), ids };
  if (!caps.writeAtomic(path.join(workspaceRoot, SNAPSHOT_FILE), next))
    return failed(built.release, SNAPSHOT_FILE);
  return { ...report, release: built.release, counts };
}

function failedReport(report, error) {
  return { ...report, ok: false, skipped: "error", error: String(error?.message || error) };
}

/**
 * Reconcile the owner's record with the shipped built-ins. Never throws; the
 * report says what happened. `capabilities` is injectable for tests.
 */
function run({ appRoot, workspaceRoot, env = process.env, now = Date.now, capabilities } = {}) {
  const report = emptyReport(appRoot && workspaceRoot ? { appRoot, workspaceRoot } : null);
  try {
    const step = prepare({ appRoot, workspaceRoot, env, capabilities }, report);
    return step.done || reconcile(step.ctx, report, now);
  } catch (error) {
    return failedReport(report, error);
  }
}

/**
 * The same sync for the start path. When the fast path does not apply, the listing the reconcile needs is built first
 * in short slices (capabilities.listAsync), so the guarded read-modify-write that follows finds the scan and the
 * shadow hashes already cached and only merges. The report is the same as `run`'s.
 */
async function runAsync({
  appRoot,
  workspaceRoot,
  env = process.env,
  now = Date.now,
  capabilities,
  slicer,
} = {}) {
  const report = emptyReport(appRoot && workspaceRoot ? { appRoot, workspaceRoot } : null);
  try {
    const step = prepare({ appRoot, workspaceRoot, env, capabilities }, report);
    if (step.done) return step.done;
    const { caps } = step.ctx;
    if (typeof caps.listAsync === "function")
      await caps.listAsync({ appRoot, workspaceRoot }, { slicer });
    return reconcile(step.ctx, report, now);
  } catch (error) {
    return failedReport(report, error);
  }
}

/** Counts from the live trees; `null` when the roots or the shipped manifest are not there. */
function liveCounts(roots) {
  if (!roots?.appRoot || !roots?.workspaceRoot) return null;
  try {
    const built = readBuiltins(roots.appRoot);
    if (!built.ok) return null;
    const listing = require("./capabilities.cjs").list(roots);
    return countRows(listing.items, built.byId.size);
  } catch {
    return null;
  }
}

/**
 * The Doctor row for the last sync: same shape as the other install rows. The counts come from a
 * live listing, so a copy the owner forked, reset or deleted since the boot shows at once; the
 * counts cached in the report are the fallback.
 */
function doctorRow(report) {
  const counts = liveCounts(report?.roots) || report?.counts;
  const row = {
    id: "builtins",
    label: "Built-in capabilities",
    ok: report?.ok !== false,
    optional: true,
    required: false,
    detail: "not checked",
  };
  if (counts) {
    row.detail = `Built-ins ${counts.builtins}, overridden ${counts.overridden}, stale ${counts.stale}`;
    row.ok = row.ok && counts.stale === 0;
  } else if (report?.skipped) row.detail = `skipped: ${report.skipped}`;
  return row;
}

module.exports = {
  MANIFEST_NAME,
  SNAPSHOT_FILE,
  IGNORED_NAMES,
  isIgnored,
  itemHash,
  itemHashSteps,
  itemHashAsync: (target, options, slicing) => runSliced(itemHashSteps(target, options), slicing),
  itemStamp,
  shadowHash,
  shadowHashSteps,
  shadowHashAsync: (target, options, slicing) =>
    runSliced(shadowHashSteps(target, options), slicing),
  readBuiltins,
  readSnapshot,
  run,
  runAsync,
  doctorRow,
};
