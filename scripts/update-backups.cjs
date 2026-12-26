"use strict";
/**
 * FRIDAY - every saved copy an update leaves, in one list with the one command that puts it back.
 *
 * Three kinds exist, each made by a different way of updating, and they are listed together here (the Updates panel's
 * History tab shows the same list):
 *   root-snapshot   backup/update-<UTC>/       npm run update:root (CMD or the app's "Update the folder"); taken back with Undo
 *   release-backup  backup/releases/<name>/    the release installer path (app or npm run update:app); restores the data folders
 *   import-backup   backups/import-<stamp>/    the app's source update and imports; restores the replaced files only
 *
 *   npm run update:backups                       list them, newest first
 *   npm run update:backups -- --restore <id>     put one back (<id> is the path shown by the list, e.g. backup/releases/1.2.5.8-...)
 *
 * Restoring never deletes the owner's newer data: a release restore moves what it replaces aside (backup/rolled-back), an
 * import restore touches only the files that import brought and keeps what lies there in its undone/ folder, a snapshot
 * undo keeps the owner's edits. Close FRIDAY first; one update runs at a time (system/update.lock).
 */
const fs = require("node:fs");
const path = require("node:path");

const electronModule = (name) => {
  try {
    return require(`../electron/${name}`);
  } catch (first) {
    if (!process.resourcesPath) throw first;
    return require(path.join(process.resourcesPath, "app.asar", "electron", name));
  }
};

const EXIT = Object.freeze({ OK: 0, FAILED: 1, REFUSED: 2 });
const SNAPSHOT_ID = /^backup\/update-\d{8}T\d{6}Z(-\d+)?$/;
const RELEASE_ID = /^backup\/releases\/[^/\\]+$/;
const IMPORT_ID = /^backups\/import-\d+$/;

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
};
const posix = (p) => String(p).replace(/\\/g, "/");
const commandFor = (id) => `npm run update:backups -- --restore "${id}"`;
const dirs = (base) => {
  try {
    return fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    return [];
  }
};
const iso = (ms) =>
  Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString() : "";

/**
 * Every saved copy under `root`, newest first: [{ kind, id, name, created, summary, restorable, command }].
 * `id` is the root-relative path with forward slashes; `command` is the CMD line that restores it.
 */
function listAllBackups(root) {
  const items = [];
  const snapshots = require("./update-root-snapshots.cjs");
  for (const snap of snapshots.listSnapshots(root)) {
    const id = `backup/${snap.name}`;
    items.push({
      kind: "root-snapshot",
      id,
      name: snap.name,
      created: snap.created,
      summary: `${snap.from.slice(0, 8) || "?"} to ${snap.to.slice(0, 8) || "?"}, ${snap.files} file(s)${snap.undone ? ", taken back" : snap.finished ? "" : ", did not finish"}`,
      restorable: snap.finished && !snap.undone && snap.exitCode === 0 && snap.phase === "applied",
      command: commandFor(id),
    });
  }
  for (const entry of dirs(path.join(root, "backup", "releases"))) {
    const meta = readJson(path.join(root, "backup", "releases", entry.name, "backup.json"));
    if (!meta) continue;
    const id = `backup/releases/${entry.name}`;
    const copied = Array.isArray(meta.copied) ? meta.copied : [];
    items.push({
      kind: "release-backup",
      id,
      name: entry.name,
      created: iso(meta.at),
      summary: `data saved before ${meta.version ? `version ${meta.version}` : "an update"}: ${copied.slice(0, 6).join(", ") || "nothing recorded"}`,
      restorable: copied.length > 0,
      command: commandFor(id),
    });
  }
  for (const entry of dirs(path.join(root, "backups"))) {
    if (!/^import-\d+$/.test(entry.name)) continue;
    const meta = readJson(path.join(root, "backups", entry.name, "import-manifest.json"));
    if (!meta) continue;
    const id = `backups/${entry.name}`;
    const count = Array.isArray(meta.files) ? meta.files.length : (meta.tops || []).length;
    items.push({
      kind: "import-backup",
      id,
      name: entry.name,
      created: iso(meta.at),
      summary: `${count} ${meta.kind === "files" ? "file(s)" : "folder(s)"} saved before a source update or import`,
      restorable: true,
      command: commandFor(id),
    });
  }
  return items.sort((a, b) =>
    String(b.created || b.name).localeCompare(String(a.created || a.name)),
  );
}

/** Puts one saved copy back. Returns { code, ok, kind, message }. Never throws. */
async function restoreBackup({ root, id, by = "cmd", deps = {} } = {}) {
  const key = posix(id || "").replace(/^\/+|\/+$/g, "");
  const refuse = (message) => ({ code: EXIT.REFUSED, ok: false, message });
  const kind = SNAPSHOT_ID.test(key)
    ? "root-snapshot"
    : RELEASE_ID.test(key)
      ? "release-backup"
      : IMPORT_ID.test(key)
        ? "import-backup"
        : "";
  if (!kind)
    return refuse(
      "That is not one of FRIDAY's saved copies. Run npm run update:backups to see them.",
    );
  const folder = path.resolve(root, ...key.split("/"));
  if (!fs.existsSync(folder))
    return refuse("That saved copy is not here any more. Nothing was changed.");
  try {
    if (kind === "root-snapshot") {
      // The snapshot undo takes the update lock itself.
      const out = await require("./update-root-snapshots.cjs").undoUpdate(
        { root, snapshot: path.basename(folder), by },
        deps,
      );
      return { code: out.code, ok: out.code === 0, kind, message: out.message };
    }
    const lock = electronModule("update-record.cjs").acquireUpdateLock(
      root,
      by === "in-app" ? "in-app" : "cmd",
    );
    if (!lock.ok) return refuse(`${lock.message} Nothing was changed.`);
    try {
      if (kind === "release-backup") {
        const meta = readJson(path.join(folder, "backup.json")) || {};
        const done = electronModule("update-safety.cjs").rollback({
          root,
          backup: folder,
          product: meta.product,
        });
        return done.ok
          ? {
              code: EXIT.OK,
              ok: true,
              kind,
              message: `Your data was restored from ${key}.${done.keptCurrent ? ` What you made since then is kept in ${posix(path.relative(root, done.keptCurrent))}.` : ""}`,
            }
          : {
              code: EXIT.FAILED,
              ok: false,
              kind,
              message: done.error || "The restore did not finish.",
            };
      }
      const done = electronModule("importer.cjs").rollbackImport({
        root,
        backup: folder,
        keepCurrent: true,
      });
      return done.ok
        ? {
            code: EXIT.OK,
            ok: true,
            kind,
            message: `The files of ${key} were put back (${(done.restored || []).length}). What lay there is kept in ${key}/undone.`,
          }
        : {
            code: EXIT.FAILED,
            ok: false,
            kind,
            message: done.error || "The restore did not finish.",
          };
    } finally {
      lock.release();
    }
  } catch (error) {
    return {
      code: EXIT.FAILED,
      ok: false,
      kind,
      message: String((error && error.message) || error),
    };
  }
}

function formatList(items) {
  if (!items.length) return "No saved copies yet. An update makes one before it changes anything.";
  const label = {
    "root-snapshot": "folder update",
    "release-backup": "release update",
    "import-backup": "source update",
  };
  return items
    .map(
      (it) =>
        `${it.id}\n  ${label[it.kind]} · ${it.created || "date unknown"} · ${it.summary}\n  ${it.restorable ? `restore: ${it.command}` : "not restorable (already taken back, unfinished or empty)"}`,
    )
    .join("\n");
}

async function cli(argv = process.argv.slice(2)) {
  const at = argv.indexOf("--root");
  const root = path.resolve(at >= 0 && argv[at + 1] ? argv[at + 1] : process.cwd());
  const restore = argv.indexOf("--restore");
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
      "npm run update:backups                      list every saved copy an update left\nnpm run update:backups -- --restore <id>    put one back (close FRIDAY first)\n",
    );
    return EXIT.OK;
  }
  if (restore >= 0) {
    const out = await restoreBackup({ root, id: argv[restore + 1] });
    (out.ok ? process.stdout : process.stderr).write(`${out.message}\n`);
    return out.code;
  }
  process.stdout.write(`${formatList(listAllBackups(root))}\n`);
  return EXIT.OK;
}

module.exports = { EXIT, listAllBackups, restoreBackup, formatList, commandFor, cli };

if (require.main === module) {
  cli().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`${String((error && error.message) || error)}\n`);
      process.exit(EXIT.FAILED);
    },
  );
}
