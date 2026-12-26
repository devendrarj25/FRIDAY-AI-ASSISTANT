/**
 * FRIDAY · shipped config files in the owner's config folder.
 *
 * The build ships defaults (kernel.yaml, models.yaml). They are copied into <root>/config once so the owner can edit
 * his own copy. A copy that never changes would also never receive what a newer version adds, so each start:
 *
 *   - missing                     → copied
 *   - same as the shipped file     → nothing to do
 *   - a version FRIDAY shipped or wrote, the shipped file is newer
 *                                 → replaced (the old copy is kept as .bak)
 *   - a version FRIDAY shipped, newer than the one in this program (the FRIDAY folder was updated first)
 *                                 → left alone: this program is the older one
 *   - edited by the owner, shipped file newer
 *                                 → his file is left exactly as it is and the shipped one is saved beside it as
 *                                   <name>.new to compare or adopt
 *
 * "FRIDAY's" is every version she ever shipped (seed-prints.json, oldest first), what this file wrote last
 * (.seed-state.json) and what the update of the folder laid down (system/update-archive.json): one of these alone would
 * take a file another route wrote for an edit of his, and it would stay old for ever. In a Git checkout Git brings the
 * file, so it is never written here. Nothing here overwrites a file the owner changed, and it never throws.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { renameWithRetry } = require("./safe-write.cjs");

const STATE = ".seed-state.json";
/** { "kernel.yaml": "~print~print" }, oldest first, from the Git history, written by scripts/retired-files.cjs. */
const PRINTS_FILE = "seed-prints.json";
const PRINT_LENGTH = 12;
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");

/** The id Git gives this content, shortened: the history names every version by it, so none has to be read again. */
const printOf = (data) =>
  crypto
    .createHash("sha1")
    .update(`blob ${data.length}\0`)
    .update(data)
    .digest("hex")
    .slice(0, PRINT_LENGTH);
/** The same text with the line ends the repository keeps. */
const withLf = (data) => Buffer.from(data.toString("latin1").replace(/\r\n/g, "\n"), "latin1");

function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** Whole or not at all: the service reads these files, and a power cut never leaves half of one. */
function put(target, data) {
  const temp = `${target}.partial`;
  fs.writeFileSync(temp, data);
  renameWithRetry(temp, target);
}

const versionOf = (file) => {
  const v = file ? readJson(file) : {};
  return Number.isInteger(v.major)
    ? [v.major, v.minor, v.patch, v.revision].map((n) => n || 0)
    : null;
};
const isNewer = (a, b) => {
  if (!a || !b) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at] > b[at];
};

/**
 * The files of this kind the owner changed in `<root>/config` ("kernel.yaml"): no version FRIDAY shipped, wrote or laid down.
 * A change of the FRIDAY folder takes them along (root-move.cjs); the new folder would begin with the defaults otherwise.
 */
function editedSeeds(root, prints = readJson(path.join(__dirname, PRINTS_FILE))) {
  const dir = path.join(root, "config");
  const state = readJson(path.join(dir, STATE));
  const laid = readJson(path.join(root, "system", "update-archive.json")).files || {};
  return Object.keys(prints).filter((name) => {
    try {
      const own = fs.readFileSync(path.join(dir, name));
      const hash = sha256(own);
      return (
        !String(prints[name])
          .split("~")
          .includes(printOf(withLf(own))) &&
        state[name] !== hash &&
        laid[`config/${name}`] !== hash
      );
    } catch {
      return false;
    }
  });
}

/** Returns [{ name, action }] with action copied | current | updated | newer | kept. */
function syncSeedConfig({ dir, names, resolve, prints = null }) {
  const results = [];
  if (!dir) return results;
  const known = prints || readJson(path.join(__dirname, PRINTS_FILE));
  const state = readJson(path.join(dir, STATE));
  const root = path.dirname(dir);
  const laid = readJson(path.join(root, "system", "update-archive.json")).files || {};
  const gitBrings = fs.existsSync(path.join(root, ".git"));
  let folderIsNewer = false;
  try {
    folderIsNewer = isNewer(
      versionOf(path.join(dir, "friday-version.json")),
      versionOf(resolve("friday-version.json")),
    );
  } catch {
    /* no version to compare */
  }
  let dirty = false;
  const remember = (name, hash) => {
    if (state[name] === hash) return;
    state[name] = hash;
    dirty = true;
  };
  for (const name of names) {
    try {
      const shipped = resolve(name);
      if (!shipped || !fs.existsSync(shipped)) continue;
      const target = path.join(dir, name);
      const next = fs.readFileSync(shipped);
      const offer = `${target}.new`;
      if (!fs.existsSync(target)) {
        put(target, next);
        remember(name, sha256(next));
        results.push({ name, action: "copied" });
        continue;
      }
      const own = fs.readFileSync(target);
      if (withLf(own).equals(withLf(next))) {
        remember(name, sha256(own));
        fs.rmSync(offer, { force: true });
        results.push({ name, action: "current" });
        continue;
      }
      const list = String(known[name] || "")
        .split("~")
        .filter(Boolean);
      const ownAt = list.indexOf(printOf(withLf(own)));
      const nextAt = list.indexOf(printOf(withLf(next)));
      const hers =
        ownAt >= 0 || state[name] === sha256(own) || laid[`config/${name}`] === sha256(own);
      if (folderIsNewer || (ownAt >= 0 && nextAt >= 0 && ownAt > nextAt)) {
        // The shipped file is the older one: it is no news for him, edited or not.
        results.push({ name, action: hers ? "newer" : "kept" });
        continue;
      }
      if (hers && !gitBrings) {
        put(`${target}.bak`, own);
        put(target, next);
        remember(name, sha256(next));
        fs.rmSync(offer, { force: true });
        results.push({ name, action: "updated" });
        continue;
      }
      // The owner's copy differs from anything FRIDAY wrote: keep it, offer the new one.
      if (!gitBrings && !(fs.existsSync(offer) && fs.readFileSync(offer).equals(next)))
        put(offer, next);
      results.push({ name, action: "kept" });
    } catch {
      /* one file never blocks the others or the start-up */
    }
  }
  if (dirty) {
    try {
      put(path.join(dir, STATE), JSON.stringify(state, null, 2));
    } catch {
      /* next start tries again */
    }
  }
  return results;
}

module.exports = { syncSeedConfig, editedSeeds, STATE, PRINTS_FILE, PRINT_LENGTH, printOf, withLf };
