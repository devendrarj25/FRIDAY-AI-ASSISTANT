// FRIDAY · tools/filesystem/bulk-rename · lib/apply
//
// Carries out a checked rename and can take it back. A journal is written before the first file moves. Files whose new
// name is another file's old name (a swap, a chain) or differs only in case go through a temporary name first. If any
// step fails, everything done so far is put back, so a folder is never left half renamed; after a crash the journal
// still knows every name, and undo reads it.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { keyOf } = require("./rename-plan.cjs");

const KEEP_JOURNALS = 50;
const there = (file) => {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

/** Renames without ever replacing a file: Windows and Linux both overwrite silently, so the target is looked at first. */
function move(from, to) {
  if (there(to) && keyOf(from) !== keyOf(to))
    throw new Error(`${path.basename(to)} appeared in the folder meanwhile`);
  fs.renameSync(from, to);
}

/**
 * Renames `items` ({dir, from, to}) in two phases. Answers `{ ok:true }`, or `{ ok:false, error, stuck }` after putting
 * everything back (`stuck` names what could not be put back).
 */
function run(items, id, rename = move) {
  const sources = new Set(items.map((item) => keyOf(path.join(item.dir, item.from))));
  const steps = [];
  const later = [];
  items.forEach((item, position) => {
    const index = item.index ?? position;
    const from = path.join(item.dir, item.from);
    const to = path.join(item.dir, item.to);
    if (sources.has(keyOf(to))) {
      const tmp = path.join(item.dir, tempName(id, index));
      steps.push([from, tmp]);
      later.push([tmp, to]);
    } else steps.push([from, to]);
  });
  const done = [];
  try {
    for (const [from, to] of [...steps, ...later]) {
      rename(from, to);
      done.push([from, to]);
    }
    return { ok: true };
  } catch (error) {
    const stuck = [];
    for (const [from, to] of done.reverse()) {
      try {
        move(to, from);
      } catch {
        stuck.push(path.basename(to));
      }
    }
    const busy = ["EBUSY", "EPERM", "EACCES"].includes(error && error.code);
    return {
      ok: false,
      stuck,
      error: busy
        ? `${path.basename(String(error.path || "A file"))} is open in another program or may not be renamed`
        : String((error && error.message) || error),
    };
  }
}

const tempName = (id, index) => `.friday-rename-${id}-${index}.tmp`;

/** The journals of one workspace, in `<FRIDAY folder>/backup/toolkits/bulk-rename`. */
function journal(root, { now = () => Date.now() } = {}) {
  const dir = path.join(root, "backup", "toolkits", "bulk-rename");
  const fileOf = (id) => path.join(dir, `${id}.json`);
  const save = (entry) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${fileOf(entry.id)}.${process.pid}.new`;
    fs.writeFileSync(tmp, JSON.stringify(entry), "utf8");
    fs.renameSync(tmp, fileOf(entry.id));
  };
  const read = (id) => {
    if (!/^[0-9a-z-]{8,60}$/.test(String(id))) return null;
    try {
      const entry = JSON.parse(fs.readFileSync(fileOf(id), "utf8"));
      return entry && entry.id === id && Array.isArray(entry.items) ? entry : null;
    } catch {
      return null;
    }
  };
  /** Newest first. */
  const list = () => {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    return names
      .map((name) => read(name.slice(0, -5)))
      .filter(Boolean)
      .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  };
  const open = (rule, folder, items) => {
    const at = now();
    const id = `${new Date(at).toISOString().slice(0, 19).replace(/[-:T]/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
    const entry = { id, at, rule, folder, state: "started", items };
    save(entry);
    for (const old of list().slice(KEEP_JOURNALS)) fs.rmSync(fileOf(old.id), { force: true });
    return entry;
  };
  const drop = (id) => fs.rmSync(fileOf(id), { force: true });
  return { open, save, read, list, drop };
}

/** Is this path still the very file the journal recorded? The file number decides; size and time where there is none. */
function isSame(file, item) {
  try {
    const info = fs.lstatSync(file, { bigint: true });
    if (item.ino && info.ino) return String(info.ino) === item.ino;
    return Number(info.size) === item.size && Number(info.mtimeMs) === item.mtimeMs;
  } catch {
    return false;
  }
}

/**
 * What undo has to move: each file found under a temporary name an interrupted run left, or under its new name. A file
 * that already has its old name is left alone, so an interrupted rename and an interrupted undo both finish cleanly.
 */
function locate(entry) {
  const back = [];
  const missing = [];
  entry.items.forEach((item, index) => {
    const at = (name) => path.join(item.dir, name);
    const move = (from) => back.push({ index, dir: item.dir, from, to: item.from });
    const tmp = [tempName(entry.id, index), tempName(undoId(entry.id), index)].find((name) =>
      there(at(name)),
    );
    if (tmp) move(tmp);
    else if (isSame(at(item.to), item)) move(item.to);
    else if (isSame(at(item.from), item)) return;
    // Saved again by a program that writes a new file: the name is what counts then.
    else if (there(at(item.to)) && (entry.state === "done" || !there(at(item.from)))) move(item.to);
    else missing.push(item.to);
  });
  return { back, missing };
}

const undoId = (id) => `${id}u`;

module.exports = { run, journal, locate, there, undoId };
