/**
 * Data migrations at boot.
 *
 * A newer build opening an older workspace reshapes stored data here, before the kernel starts. This is the one list and
 * the one ledger (database/migrations.json). Each migration runs once; its row carries the app version that applied it.
 *
 * Never throws: a failed step is returned as `error`, earlier steps stay recorded, and boot goes on.
 * FRIDAY_DATA_MIGRATIONS=0 switches it off.
 */
const fs = require("node:fs");
const path = require("node:path");
const paths = require("./friday-paths.cjs");
const safeWrite = require("./safe-write.cjs");

/** FRIDAY Test has its own data (profiles/test), so its own ledger: what it did says nothing about the other's data. */
const ledgerFile = (root) =>
  path.join(paths.layoutBase(root, "database"), "database", "migrations.json");

/**
 * One file to its new name by copy: beside it as `.partial`, compared byte by byte, then renamed. The first file stays.
 * True when the whole file is there; false (and nothing half) when it could not be done now.
 */
function copyChecked(source, target) {
  const partial = `${target}.partial`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    safeWrite.copyFileWithRetry(source, partial);
    if (!fs.readFileSync(partial).equals(fs.readFileSync(source))) throw new Error("not the same");
    safeWrite.renameWithRetry(partial, target);
    return true;
  } catch {
    try {
      fs.rmSync(partial, { force: true });
    } catch {
      /* thrown away by the next try */
    }
    return false;
  }
}

/**
 * Built-in workspace migrations, oldest first. `run` answers false when a file is in use or the disk is full: the step is
 * not recorded, nothing is broken (the old place is still read), and the next start tries again.
 */
const MIGRATIONS = [
  {
    id: "0001-config-capabilities",
    describe: "create config/capabilities.json for persisted capability toggles",
    run(root) {
      const file = path.join(paths.layoutBase(root, "config"), "config", "capabilities.json");
      // A missing main file with a readable .bak is a record the readers still find (capabilities.cjs
      // readStateFile): a fresh {} would hide its forks and tombstones, so nothing is created.
      if (fs.existsSync(file) || safeWrite.readJsonSafe(`${file}.bak`, null).value) return;
      safeWrite.writeJsonSafe(file, {}, 2, { keepBackup: false });
    },
  },
  {
    id: "0002-voiceprint-home",
    describe: "copy the voiceprint from the Windows user data to security/voiceprint.json",
    run: (root) => require("./voiceprint.cjs").adoptFormer(root),
  },
];

/** The rows of a ledger text (a leading byte order mark is ignored), or null when it is not a JSON list. */
function parseRows(text) {
  try {
    const value = JSON.parse(String(text).replace(/^\uFEFF/, ""));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function rowsOf(file, fsApi) {
  try {
    return parseRows(fsApi.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The one rule for reading the ledger: the main file answers when it is a JSON list; otherwise a .bak that is a JSON list
 * answers. Truncated JSON, an empty file, and valid JSON that is not a list ("{}", "null") all count as damaged.
 * Returns the rows and where they came from ("file", "backup", or "none" when there is no ledger yet), or null
 * when a ledger exists but neither it nor its backup can be read.
 */
function readLedger(root, { fsApi = fs } = {}) {
  const file = ledgerFile(root);
  const backup = `${file}.bak`;
  if (!fsApi.existsSync(file) && !fsApi.existsSync(backup)) return { rows: [], source: "none" };
  const main = rowsOf(file, fsApi);
  if (main) return { rows: main, source: "file" };
  const saved = rowsOf(backup, fsApi);
  return saved ? { rows: saved, source: "backup" } : null;
}

/**
 * Makes the ledger safe for a runner that reads only the main file: a damaged main file with a good backup is
 * rebuilt from that backup. False means "leave it alone and run nothing": the ledger exists but cannot be
 * read, or the backup could not be copied over a locked main file. Never throws.
 */
function settleLedger(root, { fsApi = fs } = {}) {
  const ledger = readLedger(root, { fsApi });
  if (!ledger) return false;
  if (ledger.source !== "backup") return true;
  try {
    const file = ledgerFile(root);
    fsApi.copyFileSync(`${file}.bak`, file);
    return true;
  } catch {
    return false;
  }
}

function appliedMigrations(root) {
  return readLedger(root)?.rows || [];
}

function run(
  root,
  appVersion,
  { env = process.env, migrations = MIGRATIONS, now = Date.now } = {},
) {
  if (String(env.FRIDAY_DATA_MIGRATIONS ?? "1").trim() === "0")
    return { applied: [], skipped: "disabled" };
  if (!root) return { applied: [], error: "no FRIDAY folder is set" };
  try {
    const ledger = readLedger(root);
    if (!ledger)
      return { applied: [], error: "the migration ledger is damaged and was left as it is" };
    const rows = ledger.rows;
    const seen = new Set(rows.map((row) => row && row.id));
    const pending = migrations.filter((migration) => !seen.has(migration.id));
    if (!pending.length) {
      // Nothing to run, but a damaged main file still goes back to what its good backup says.
      settleLedger(root);
      return { applied: [] };
    }

    const file = ledgerFile(root);
    // The ledger read from the main file is copied to .bak before anything runs. A ledger read from the backup
    // never overwrites it: the main file is the damaged one then.
    const backup = `${file}.bak`;
    let before = null;
    let copied = false;
    if (ledger.source === "file") {
      try {
        before = fs.existsSync(backup) ? fs.readFileSync(backup) : null;
        fs.copyFileSync(file, backup);
        copied = true;
      } catch {
        /* the write below keeps a backup of its own */
      }
    }
    const applied = [];
    const waiting = [];
    let error = null;
    for (const migration of pending) {
      try {
        if (migration.run(root) === false) {
          waiting.push(migration.id);
          continue;
        }
      } catch (cause) {
        error = `${migration.id} failed: ${cause && cause.message ? cause.message : cause}`;
        break;
      }
      rows.push({
        id: migration.id,
        appliedAt: now(),
        ...(appVersion ? { appVersion: String(appVersion) } : {}),
      });
      applied.push(migration.id);
    }
    if (applied.length) {
      safeWrite.writeJsonSafe(file, rows, 2, { keepBackup: ledger.source === "file" });
    } else if (copied) {
      // Nothing was recorded, so the backup goes back to what it was.
      try {
        if (before) fs.writeFileSync(backup, before);
        else fs.rmSync(backup, { force: true });
      } catch {
        /* a copy of the unchanged ledger is as good as the old backup */
      }
    }
    return {
      applied,
      ...(waiting.length ? { waiting } : {}),
      ...(error ? { error } : {}),
    };
  } catch (cause) {
    return { applied: [], error: String(cause && cause.message ? cause.message : cause) };
  }
}

/** Was this step done here? For a step of one item (`0003-plugin-data/<id>`), which runs where the item is known. */
const isApplied = (root, id) => appliedMigrations(root).some((row) => row && row.id === id);

/** Records a step that ran outside `run`. False when the ledger cannot be written: the step then runs again. */
function record(root, id, { now = Date.now } = {}) {
  const ledger = readLedger(root);
  if (!ledger) return false;
  if (ledger.rows.some((row) => row && row.id === id)) return true;
  try {
    safeWrite.writeJsonSafe(ledgerFile(root), [...ledger.rows, { id, appliedAt: now() }], 2, {
      keepBackup: ledger.source === "file",
    });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  copyChecked,
  isApplied,
  record,
  MIGRATIONS,
  ledgerFile,
  readLedger,
  settleLedger,
  appliedMigrations,
  run,
};
