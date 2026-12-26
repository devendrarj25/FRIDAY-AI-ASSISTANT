"use strict";
/**
 * FRIDAY - the housekeeping of the snapshots that scripts/update-root.cjs takes (backup/update-<UTC>/): list them, remove
 * one, keep only the newest few, and take the last update back (Undo). This is the only file that deletes anything, and
 * only inside backup/ (the update's own snapshot folders); update-root.cjs itself never deletes, resets, stashes or cleans.
 *
 * Undo moves the branch back with `git reset --keep <from>`: git keeps local edits (and refuses to overwrite them), it
 * never deletes untracked data, and a data file that went missing comes back from the snapshot (an existing file is never
 * overwritten). A SQLite -wal/-shm/-journal comes back only together with its database (restoreDataSets).
 */
const fs = require("node:fs");
const path = require("node:path");

/** The engine, loaded when first used (it loads this file the same way, so neither needs the other at load time). */
const engine = () => require("./update-root.cjs");
const updateRecord = () => engine().updateRecord;
const updateGit = () => require("./update-git.cjs");
const sourceUpdate = () => engine().electronModule("source-update.cjs");

/**
 * The working files SQLite keeps next to a database (`<db>-wal`, `<db>-shm`, `<db>-journal`). They belong to the database
 * file beside them and to the moment they were written: SQLite deletes or truncates them itself when it checkpoints or
 * closes, so a missing or empty one is normal, never a loss. An old copy put back next to a newer database is replayed
 * over newer pages on the next open (newer chats and memory gone, forgotten items back, and the integrity check still
 * passes). So a sidecar is never restored on its own: only together with its database, from the same snapshot.
 */
const SQLITE_SIDECAR = /-(wal|shm|journal)$/i;
const SQLITE_SUFFIXES = Object.freeze(["-wal", "-shm", "-journal"]);
const isSqliteSidecar = (rel) => SQLITE_SIDECAR.test(String(rel || ""));
/** The database a sidecar belongs to (`database/friday.sqlite3-wal` -> `database/friday.sqlite3`). */
const sqliteDatabaseOf = (rel) => String(rel || "").replace(SQLITE_SIDECAR, "");

/**
 * Puts back the copied data files a snapshot holds, SQLite-safe. `needs(item)` says which manifest items need putting back
 * (Undo: the missing ones). A plain file is copied back. A database is copied back together with the sidecars the same
 * snapshot holds for it; any sidecar of it that is in the folder now (from another moment) is first moved into the
 * snapshot's set-aside/ folder (kept, never deleted), and when one cannot be moved the database is left as it is. A sidecar
 * whose database is not put back is never copied. Returns { restored, sidecarsLeft, setAside, failed } (paths).
 */
function restoreDataSets({ root, snapshotDir, items, needs }) {
  const out = { restored: [], sidecarsLeft: [], setAside: [], failed: [] };
  const copied = (Array.isArray(items) ? items : []).filter(
    (item) => item && item.copied && typeof item.path === "string",
  );
  const live = (rel) => path.join(root, ...rel.split("/"));
  const saved = (rel) => path.join(snapshotDir, "files", ...rel.split("/"));
  // A name that merely ends in -wal/-shm/-journal (an owner's `notes-journal`) is a plain file: it counts as a SQLite
  // working file only when its database is in the snapshot's list or in the folder now.
  const listed = new Set(
    (Array.isArray(items) ? items : [])
      .filter((item) => item && typeof item.path === "string")
      .map((item) => item.path),
  );
  const asSidecar = (rel) =>
    isSqliteSidecar(rel) &&
    (listed.has(sqliteDatabaseOf(rel)) || fs.existsSync(live(sqliteDatabaseOf(rel))));
  const sidecarsOf = new Map();
  for (const item of copied) {
    if (!asSidecar(item.path)) continue;
    const db = sqliteDatabaseOf(item.path);
    sidecarsOf.set(db, [...(sidecarsOf.get(db) || []), item.path]);
  }
  const put = (rel) => {
    const dest = live(rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(saved(rel), dest);
  };
  const setAside = (rel) => {
    let target = path.join(snapshotDir, "set-aside", ...rel.split("/"));
    for (let i = 1; fs.existsSync(target); i += 1) {
      target = path.join(snapshotDir, "set-aside", ...`${rel}.${i}`.split("/"));
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(live(rel), target);
  };
  const handled = new Set();
  for (const item of copied) {
    if (asSidecar(item.path) || !needs(item)) continue;
    const sidecars = sidecarsOf.get(item.path) || [];
    // A database put back from the snapshot must not meet a working file of another moment.
    let clear = true;
    for (const suffix of SQLITE_SUFFIXES) {
      const rel = `${item.path}${suffix}`;
      if (!fs.existsSync(live(rel))) continue;
      try {
        setAside(rel);
        out.setAside.push(rel);
      } catch {
        clear = false;
      }
    }
    if (!clear) {
      out.failed.push(item.path);
      continue;
    }
    try {
      put(item.path);
      out.restored.push(item.path);
    } catch {
      out.failed.push(item.path);
      continue;
    }
    for (const rel of sidecars) {
      handled.add(rel);
      try {
        put(rel);
        out.restored.push(rel);
      } catch {
        out.failed.push(rel);
      }
    }
  }
  for (const item of copied) {
    if (asSidecar(item.path) && !handled.has(item.path) && needs(item)) {
      out.sidecarsLeft.push(item.path);
    }
  }
  return out;
}

/**
 * Removes a folder the update itself made: only inside <root>/backup/update-<UTC>/ (the snapshot or something in it).
 * Anything else is refused and left alone.
 */
function removeTree(root, dir) {
  const base = path.resolve(root, "backup");
  const target = path.resolve(dir);
  const rel = path.relative(base, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return false;
  if (!engine().SNAPSHOT_NAME.test(rel.split(path.sep)[0])) return false;
  try {
    fs.rmSync(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Every snapshot of earlier runs, newest first, with what the panel lists. */
function listSnapshots(root) {
  const base = path.join(root, "backup");
  let entries = [];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && engine().SNAPSHOT_NAME.test(entry.name))
    .map((entry) => {
      const dir = path.join(base, entry.name);
      const manifest = engine().readJson(path.join(dir, "manifest.json")) || {};
      const files = Array.isArray(manifest.files) ? manifest.files.filter((f) => f.copied) : [];
      return {
        name: entry.name,
        created: String(manifest.created || ""),
        branch: String(manifest.branch || ""),
        from: String(manifest.from || ""),
        to: String(manifest.to || ""),
        finished: manifest.finished === true,
        exitCode: Number.isInteger(manifest.exitCode) ? manifest.exitCode : null,
        phase: String(manifest.phase || ""),
        route: String(manifest.route || "git"),
        undone: manifest.undone === true,
        files: files.length,
        bytes: files.reduce((sum, f) => sum + (Number(f.size) || 0), 0),
        hasPatch: fs.existsSync(path.join(dir, "local-changes.patch")),
      };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * Removes one snapshot folder. Confined to backup/update-<UTC>; refuses the newest snapshot (the one Undo needs) and a
 * snapshot that is still being written.
 */
function removeSnapshot(root, name) {
  if (!engine().SNAPSHOT_NAME.test(String(name || "")))
    return { ok: false, error: "That is not an update snapshot." };
  const all = listSnapshots(root);
  const row = all.find((entry) => entry.name === name);
  if (!row) return { ok: false, error: "That snapshot is not here any more." };
  if (all[0] && all[0].name === name && row.exitCode === engine().EXIT.OK && !row.undone) {
    return {
      ok: false,
      error:
        "This is the newest update's snapshot; Undo needs it. Remove it after the next update.",
    };
  }
  if (!row.finished && Date.now() - (Date.parse(row.created) || 0) < 60 * 60 * 1000) {
    return { ok: false, error: "This snapshot belongs to an update that may still be running." };
  }
  try {
    return removeTree(root, path.join(root, "backup", name))
      ? { ok: true }
      : { ok: false, error: "The snapshot could not be removed." };
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

/**
 * True when a snapshot holds the only copy of something of the owner's: an archive run's local-files/ (edits that were
 * replaced or kept) or the first run's snapshot (manifest.firstRun: what the first archive replaced, unknowable later).
 */
function holdsOwnerCopies(dir) {
  const manifest = engine().readJson(path.join(dir, "manifest.json")) || {};
  if (manifest.firstRun === true) return true;
  try {
    return fs.readdirSync(path.join(dir, "local-files")).length > 0;
  } catch {
    return false;
  }
}

/**
 * Keeps the newest `keep` finished snapshots; never an unfinished one and never the newest. An older snapshot that holds
 * the owner's only copies (holdsOwnerCopies) stays too; only its files/ folder (data copies of data an update never
 * changes) is dropped.
 */
function pruneSnapshots(root, { keep = engine().SNAPSHOT_KEEP } = {}) {
  const removed = [];
  const trimmed = [];
  const all = listSnapshots(root);
  const done = all.filter((row) => row.finished);
  for (const row of done.slice(Math.max(1, keep))) {
    const dir = path.join(root, "backup", row.name);
    if (holdsOwnerCopies(dir)) {
      if (fs.existsSync(path.join(dir, "files")) && removeTree(root, path.join(dir, "files"))) {
        trimmed.push(row.name);
      }
      continue;
    }
    if (removeSnapshot(root, row.name).ok) removed.push(row.name);
  }
  return { removed, trimmed };
}

/**
 * Takes the last update back: the branch moves to where it was (git reset --keep: it keeps your local edits and refuses
 * to overwrite them, and never deletes untracked data), data files that went missing come back from the snapshot (an
 * existing file is never overwritten), and dependencies are reinstalled only when the lockfile differs. Refuses with the
 * real reason when the folder moved on since (a later commit, a rebase, a lock held).
 * options: { root, snapshot, by, onEvent }.
 */
async function undoUpdate(options = {}, depsIn = {}) {
  const deps = { ...engine().defaultDeps(), ...depsIn };
  const root = path.resolve(options.root || process.cwd());
  const rows = [];
  const emit = (event) => {
    try {
      if (typeof options.onEvent === "function") options.onEvent({ at: Date.now(), ...event });
    } catch {
      /* listeners never stop an undo */
    }
  };
  const done = (code, message) => {
    emit({ type: "done", code, message });
    return { code, rows, message, undo: true };
  };
  const row = listSnapshots(root).find((entry) => entry.name === options.snapshot);
  if (!row) return done(engine().EXIT.REFUSED, "That snapshot is not here, so nothing was undone.");
  if (row.route === "archive") return undoArchive({ root, row, options, deps, rows, done, emit });
  if (
    !row.from ||
    !row.to ||
    row.exitCode !== engine().EXIT.OK ||
    row.phase !== "applied" ||
    row.undone
  ) {
    return done(
      engine().EXIT.REFUSED,
      "Only an update that ended well and was not undone yet can be taken back. Nothing was changed.",
    );
  }
  // Loaded before the sources go back: the version before may not have this file.
  const summary = require("./update-summary.cjs");
  updateGit();
  const lock = updateRecord().acquireUpdateLock(root, options.by === "in-app" ? "in-app" : "cmd");
  if (!lock.ok) return done(engine().EXIT.REFUSED, `${lock.message} Nothing was changed.`);
  try {
    const git = (args, extra) => engine().runGit(root, args, extra);
    const gitDirOut = git(["rev-parse", "--absolute-git-dir"]);
    const gitDir = gitDirOut.status === 0 ? gitDirOut.stdout.trim() : path.join(root, ".git");
    const busy = [
      "rebase-merge",
      "rebase-apply",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
    ].find((n) => fs.existsSync(path.join(gitDir, n)));
    if (busy)
      return done(
        engine().EXIT.REFUSED,
        `A ${busy.replace(/_HEAD$/, "")} is in progress in this folder. Finish or abort it first. Nothing was changed.`,
      );
    const head = git(["rev-parse", "HEAD"]).stdout.trim();
    if (head !== row.to) {
      return done(
        engine().EXIT.REFUSED,
        `This folder is at ${head.slice(0, 8)}, not at ${row.to.slice(0, 8)} where that update ended, so it moved on since. Nothing was changed.`,
      );
    }
    if (git(["cat-file", "-e", `${row.from}^{commit}`]).status !== 0) {
      return done(
        engine().EXIT.REFUSED,
        `The earlier commit ${row.from.slice(0, 8)} is no longer in this folder's history. Nothing was changed.`,
      );
    }
    emit({ type: "step", step: 1, steps: 3, text: `Moving back to ${row.from.slice(0, 8)}` });
    const reset = git(["reset", "--keep", row.from]);
    if (reset.status !== 0) {
      return done(
        engine().EXIT.REFUSED,
        `Git did not move back, because it would overwrite changes of yours (${reset.stderr.trim().split(/\r?\n/)[0] || "no message"}). Nothing was changed.`,
      );
    }
    rows.push({
      state: "UPDATED",
      what: "sources",
      detail: `${row.to.slice(0, 8)} -> ${row.from.slice(0, 8)}`,
    });
    emit({ type: "step", step: 2, steps: 3, text: "Checking your data" });
    // A data file that went missing comes back; one that exists is never touched. A SQLite -wal/-shm/-journal comes back
    // only together with its database (restoreDataSets): SQLite removes them itself when it closes.
    const snapshotDir = path.join(root, "backup", row.name);
    const manifest = engine().readJson(path.join(snapshotDir, "manifest.json")) || {};
    const back = restoreDataSets({
      root,
      snapshotDir,
      items: manifest.files,
      needs: (item) => !fs.existsSync(path.join(root, ...item.path.split("/"))),
    });
    const restoredCount = back.restored.length;
    rows.push({
      state: "KEPT",
      what: "your data",
      detail: [
        restoredCount
          ? `${restoredCount} missing file(s) restored from the snapshot`
          : "nothing was missing",
        ...(back.setAside.length
          ? [
              `${back.setAside.length} database working file(s) of another moment moved to ${path.posix.join("backup", row.name, "set-aside")}`,
            ]
          : []),
        ...(back.failed.length
          ? [
              `${back.failed.length} file(s) could not be put back: ${back.failed.slice(0, 4).join(", ")}`,
            ]
          : []),
      ].join("; "),
    });
    const changed = engine().changedNames(root, row.to, row.from) || [];
    const pendingSetup = [
      ...(changed.some((n) => n === "package.json" || n === "package-lock.json") ? ["npm ci"] : []),
      ...(changed.some((n) => /(^|\/)requirements[^/]*\.txt$/.test(n))
        ? ["npm run setup:python"]
        : []),
    ];
    emit({
      type: "step",
      step: 3,
      steps: 3,
      text: pendingSetup.length ? "Reinstalling packages" : "Done",
    });
    const remaining = [];
    if (pendingSetup.includes("npm ci")) {
      const code = await deps.runNpm(["ci"], root);
      if (code !== 0) remaining.push("npm ci");
      rows.push({
        state: code === 0 ? "DONE" : "NOTICE",
        what: "npm packages",
        detail:
          code === 0
            ? "reinstalled from the lockfile"
            : `npm ci ended with ${code}; run npm run setup`,
      });
    }
    if (pendingSetup.includes("npm run setup:python")) remaining.push("npm run setup:python");
    const state = updateGit().gitStateSync(root);
    updateRecord().recordUpdate(root, {
      updatedBy: options.by === "in-app" ? "in-app" : "cmd",
      sourceCommit: state.commit,
      branch: state.branch || row.branch,
      version: engine().publicVersion(root),
      pendingSetup: remaining,
    });
    try {
      manifest.undone = true;
      summary.markUndone(root);
      fs.writeFileSync(
        path.join(root, "backup", row.name, "manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
    } catch {
      /* the folder is already back */
    }
    return done(
      engine().EXIT.OK,
      `The update was taken back. Sources are at ${row.from.slice(0, 8)} again. Build again to get a matching EXE.`,
    );
  } finally {
    lock.release();
  }
}

/**
 * What an archive update brought new: { path: sha256 }. A snapshot of an older script holds only the number, but the
 * baseline of today without the baseline of before gives the names; { known: false } when neither does (its first run).
 */
function addedBy({ manifest, baseline, before, replaced }) {
  if (manifest.addedFiles && typeof manifest.addedFiles === "object")
    return { known: true, files: manifest.addedFiles };
  if (!manifest.added) return { known: true, files: {} };
  if (!baseline || !before || !before.files) return { known: false, files: {} };
  const was = new Set([...Object.keys(before.files), ...replaced]);
  return {
    known: true,
    files: Object.fromEntries(Object.entries(baseline.files).filter(([rel]) => !was.has(rel))),
  };
}

/**
 * Takes an archive update back (a folder with no .git, scripts/update-root-archive.cjs). Only files this update replaced
 * are put back, from backup/update-<UTC>/replaced/, and only when you have not edited them since; a file it moved to
 * removed/ goes back to its place when nothing is there. A file it brought new is moved into added/ of the snapshot (never
 * deleted), so that no build mixes two versions; one you edited since stays and is named. The baseline goes back too.
 * Cut off in the middle (power, a killed console) it can be started again and goes on; an update instead lays down every
 * file, because the baseline that no longer fits the folder is moved into the snapshot before the first file changes.
 */
async function undoArchive({ root, row, options, deps, rows, done, emit }) {
  const E = engine();
  if (row.exitCode !== E.EXIT.OK || row.phase !== "applied" || row.undone) {
    return done(
      E.EXIT.REFUSED,
      "Only an update that ended well and was not undone yet can be taken back. Nothing was changed.",
    );
  }
  const lock = updateRecord().acquireUpdateLock(root, options.by === "in-app" ? "in-app" : "cmd");
  if (!lock.ok) return done(E.EXIT.REFUSED, `${lock.message} Nothing was changed.`);
  try {
    const dir = path.join(root, "backup", row.name);
    const archive = require("./update-root-archive.cjs");
    // All that is needed is loaded now: the files on the disk become the older ones while this runs.
    const { renameWithRetry } = E.electronModule("safe-write.cjs");
    const contract = E.electronModule("friday-contract.cjs");
    const summary = require("./update-summary.cjs");
    const { setBaselineAside } = sourceUpdate();
    const baselineFile = path.join(root, ...archive.BASELINE_FILE.split("/"));
    const undoing = path.join(dir, "baseline-undoing.json");
    const known = fs.existsSync(undoing) ? null : archive.readBaseline(root);
    if (known) require("./atomic-json.cjs").atomicWriteJson(undoing, known);
    const baseline = E.readJson(undoing);
    const clear = setBaselineAside(root);
    /** A copy that is whole or not there: a cut leaves the file of before. */
    const layBack = (from, dest) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(from, `${dest}.partial`);
      renameWithRetry(`${dest}.partial`, dest);
    };
    const hashOf = (file) =>
      require("node:crypto").createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const listTree = (base) => {
      const out = [];
      const walk = (rel) => {
        let entries = [];
        try {
          entries = fs.readdirSync(path.join(base, rel), { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const child = rel ? `${rel}/${entry.name}` : entry.name;
          if (entry.isDirectory()) walk(child);
          else if (entry.isFile()) out.push(child);
        }
      };
      walk("");
      return out;
    };
    emit({ type: "step", step: 1, steps: 2, text: "Putting back the files this update replaced" });
    let restored = 0;
    const edited = [];
    // In use by another program (an editor, a virus scan, FRIDAY herself): not his edit, and the folder is not back yet.
    const held = [];
    const sort = (rel, error) =>
      (/^(EPERM|EBUSY|EACCES)$/.test(String(error?.code)) ? held : edited).push(rel);
    const manifest = E.readJson(path.join(dir, "manifest.json")) || {};
    const before = path.join(dir, "baseline-before.json");
    const replaced = listTree(path.join(dir, "replaced"));
    // Judged now: package.json and the scripts below are about to go back.
    const added = addedBy({ manifest, baseline, before: E.readJson(before), replaced });
    for (const rel of replaced) {
      const dest = path.join(root, ...rel.split("/"));
      const old = path.join(dir, "replaced", ...rel.split("/"));
      try {
        const expected = baseline?.files?.[rel];
        // A lockfile setup refreshed since is no edit of yours, and it has to fit the package.json that goes back.
        if (
          !archive.isMachineLock(rel) &&
          expected &&
          fs.existsSync(dest) &&
          ![expected, hashOf(old)].includes(hashOf(dest))
        ) {
          edited.push(rel);
          continue;
        }
        layBack(old, dest);
        restored += 1;
      } catch (error) {
        fs.rmSync(`${dest}.partial`, { force: true });
        sort(rel, error);
      }
    }
    let movedBack = 0;
    for (const rel of listTree(path.join(dir, "removed"))) {
      const dest = path.join(root, ...rel.split("/"));
      if (fs.existsSync(dest)) continue;
      try {
        layBack(path.join(dir, "removed", ...rel.split("/")), dest);
        movedBack += 1;
      } catch (error) {
        sort(rel, error);
      }
    }
    const takeOut = [];
    for (const [rel, hash] of Object.entries(added.files)) {
      if (archive.isOwnerPath(rel) || sourceUpdate().isProtectedLocal(rel)) continue;
      try {
        const file = path.join(root, ...rel.split("/"));
        if (!fs.existsSync(file)) continue;
        if (hashOf(file) === hash || archive.isMachineLock(rel)) takeOut.push(rel);
        else edited.push(rel);
      } catch (error) {
        sort(rel, error);
      }
    }
    if (held.length) {
      rows.push({
        state: "NEEDS YOU",
        what: "files in use",
        detail: `${held.length} file(s) are held by another program: ${held.slice(0, 4).join(", ")}`,
      });
      return done(
        E.EXIT.FAILED,
        "The update is only partly taken back, because another program holds some files. Close FRIDAY and any editor, then take it back again: it goes on where it stopped. Do not build before that. Your data was not touched.",
      );
    }
    const takenOut = archive.moveIntoSnapshot({
      root,
      snapshot: dir,
      group: "added",
      names: takeOut,
      contract,
    }).length;
    rows.push({
      state: "UPDATED",
      what: "sources",
      detail: `${restored} file(s) put back${movedBack ? `, ${movedBack} returned from removed/` : ""}${takenOut ? `, ${takenOut} new one(s) taken out (kept in backup/${row.name}/added)` : ""}`,
    });
    if (takenOut < takeOut.length || !added.known) {
      rows.push({
        state: "NOTICE",
        what: "new files",
        detail: added.known
          ? `${takeOut.length - takenOut} new file(s) are held by another program and stay; close FRIDAY and any editor, then delete them or update again`
          : `${manifest.added} file(s) this update brought new stay: it was the first one here, so it kept no list of them`,
      });
    }
    if (edited.length) {
      rows.push({
        state: "NOTICE",
        what: "your edits",
        detail: `${edited.length} file(s) were edited after the update and stay as they are: ${edited.slice(0, 4).join(", ")}`,
      });
    }
    emit({ type: "step", step: 2, steps: 2, text: "Restoring the record" });
    // The baseline goes back to what it said before this update. A first run had none (manifest.firstRun, no
    // baseline-before.json): the baseline this update wrote describes files that were just put back, so it is set aside
    // (system/update-archive.json -> .stale, never deleted) and the next run takes the safe no-baseline path, which saves
    // every file it replaces first, instead of reading the restored files as your edits.
    let baselineBack = false;
    if (manifest.firstRun !== true && fs.existsSync(before)) {
      try {
        layBack(before, baselineFile);
        baselineBack = true;
        for (const end of ["", ".bak"])
          if (fs.existsSync(`${baselineFile}${end}.stale`))
            renameWithRetry(
              `${baselineFile}${end}.stale`,
              path.join(dir, `baseline-after.json${end}`),
            );
      } catch {
        /* set aside below: the next update starts without one */
      }
    }
    if (!baselineBack && !clear) {
      rows.push({
        state: "NOTICE",
        what: "record",
        detail: `${archive.BASELINE_FILE} could not be set aside; rename it to update-archive.json.stale before the next update`,
      });
    }
    const packages = replaced.some((n) => /^package(-lock)?\.json$/.test(n));
    const python = replaced.some((n) => /(^|\/)requirements[^/]*\.txt$/.test(n));
    const pendingSetup = [
      ...(packages ? ["npm ci"] : []),
      ...(python ? ["npm run setup:python"] : []),
    ];
    updateRecord().recordUpdate(root, {
      updatedBy: options.by === "in-app" ? "in-app" : "cmd",
      // The commit this folder was at before the update; "" when it was not known (a first run), so the record no longer
      // names the commit that was just taken back.
      sourceCommit: typeof manifest.from === "string" ? manifest.from : "",
      version: E.publicVersion(root),
      pendingSetup,
    });
    try {
      manifest.undone = true;
      summary.markUndone(root);
      fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    } catch {
      /* the folder is already back */
    }
    return done(
      E.EXIT.OK,
      `The update was taken back: ${restored} file(s) restored${takenOut ? `, ${takenOut} new one(s) taken out (kept in the snapshot, nothing is deleted)` : ""}${pendingSetup.length ? `; run ${pendingSetup.join(" and ")}, then build again` : "; build again to get a matching EXE"}.`,
    );
  } finally {
    lock.release();
  }
}

module.exports = {
  SQLITE_SIDECAR,
  isSqliteSidecar,
  sqliteDatabaseOf,
  restoreDataSets,
  removeTree,
  listSnapshots,
  removeSnapshot,
  pruneSnapshots,
  addedBy,
  undoUpdate,
};
