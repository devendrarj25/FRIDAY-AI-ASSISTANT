"use strict";
/**
 * FRIDAY - the housekeeping of the snapshots that scripts/update-root.cjs takes (backup/update-<UTC>/): list them, remove
 * one, keep only the newest few, and take the last update back (Undo). This is the only file that deletes anything, and
 * only inside backup/ (the update's own snapshot folders); update-root.cjs itself never deletes, resets, stashes or cleans.
 *
 * Undo moves the branch back with `git reset --keep <from>`: git keeps local edits (and refuses to overwrite them), it
 * never deletes untracked data, and a data file that went missing comes back from the snapshot (an existing file is never
 * overwritten).
 */
const fs = require("node:fs");
const path = require("node:path");

/** The engine, loaded when first used (it loads this file the same way, so neither needs the other at load time). */
const engine = () => require("./update-root.cjs");
const updateRecord = () => engine().updateRecord;
const updateGit = () => require("./update-git.cjs");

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
    // A data file that went missing comes back; one that exists is never touched.
    const manifest = engine().readJson(path.join(root, "backup", row.name, "manifest.json")) || {};
    let back = 0;
    for (const item of Array.isArray(manifest.files) ? manifest.files : []) {
      if (!item.copied || typeof item.path !== "string") continue;
      const dest = path.join(root, ...item.path.split("/"));
      if (fs.existsSync(dest)) continue;
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(
          path.join(root, "backup", row.name, "files", ...item.path.split("/")),
          dest,
        );
        back += 1;
      } catch {
        /* reported by the count */
      }
    }
    rows.push({
      state: "KEPT",
      what: "your data",
      detail: back ? `${back} missing file(s) restored from the snapshot` : "nothing was missing",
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
 * Takes an archive update back (a folder with no .git, scripts/update-root-archive.cjs). Only files this update replaced
 * are put back, from backup/update-<UTC>/replaced/, and only when you have not edited them since; a file it moved to
 * removed/ goes back to its place when nothing is there. New files stay (nothing is ever deleted), and the baseline the
 * update replaced is restored.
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
    const baseline = archive.readBaseline(root);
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
    for (const rel of listTree(path.join(dir, "replaced"))) {
      const dest = path.join(root, ...rel.split("/"));
      try {
        const expected = baseline?.files[rel];
        if (expected && fs.existsSync(dest) && hashOf(dest) !== expected) {
          edited.push(rel);
          continue;
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(dir, "replaced", ...rel.split("/")), dest);
        restored += 1;
      } catch {
        edited.push(rel);
      }
    }
    let movedBack = 0;
    for (const rel of listTree(path.join(dir, "removed"))) {
      const dest = path.join(root, ...rel.split("/"));
      if (fs.existsSync(dest)) continue;
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(dir, "removed", ...rel.split("/")), dest);
        movedBack += 1;
      } catch {
        /* reported by the count */
      }
    }
    rows.push({
      state: "UPDATED",
      what: "sources",
      detail: `${restored} file(s) put back${movedBack ? `, ${movedBack} returned from removed/` : ""}`,
    });
    if (edited.length) {
      rows.push({
        state: "NOTICE",
        what: "your edits",
        detail: `${edited.length} file(s) were edited after the update and stay as they are: ${edited.slice(0, 4).join(", ")}`,
      });
    }
    emit({ type: "step", step: 2, steps: 2, text: "Restoring the record" });
    const before = path.join(dir, "baseline-before.json");
    if (fs.existsSync(before)) {
      try {
        fs.copyFileSync(before, path.join(root, ...archive.BASELINE_FILE.split("/")));
      } catch {
        /* the next update just starts without one */
      }
    }
    const manifest = E.readJson(path.join(dir, "manifest.json")) || {};
    const packages = listTree(path.join(dir, "replaced")).some((n) =>
      /^package(-lock)?\.json$/.test(n),
    );
    updateRecord().recordUpdate(root, {
      updatedBy: options.by === "in-app" ? "in-app" : "cmd",
      ...(manifest.from ? { sourceCommit: manifest.from } : {}),
      version: E.publicVersion(root),
      pendingSetup: packages ? ["npm ci"] : [],
    });
    try {
      manifest.undone = true;
      fs.writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    } catch {
      /* the folder is already back */
    }
    return done(
      E.EXIT.OK,
      `The update was taken back: ${restored} file(s) restored. New files it added stay (nothing is deleted)${packages ? "; run npm ci, then build again" : "; build again to get a matching EXE"}.`,
    );
  } finally {
    lock.release();
  }
}

module.exports = { removeTree, listSnapshots, removeSnapshot, pruneSnapshots, undoUpdate };
