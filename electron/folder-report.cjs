/**
 * FRIDAY · what lies in her folder (main process and scan worker).
 *
 * The one table (friday-contract.cjs PATHS) says whose a path is. This module holds it against the disk and says what is
 * not as it should be, repairs FRIDAY's own files, and tidies what is in the way:
 *
 *   report()   read only, in the scan worker (scan-worker.cjs "folder-report"): every row is
 *              { path, where: "app" | "root", kind, state, why, fix, name? }
 *              state  missing | changed    one of FRIDAY's own files in the installed app (builtins.json `files`)
 *                     stale                left behind by an older FRIDAY or by a broken-off download
 *                     misplaced            an item of his in a folder of hers
 *                     duplicate            the same file twice
 *                     stray                waits for him, or belongs to something that is not here any more
 *                     unknown              a file or folder no row of the table names: his
 *              fix    repair | tidy | name (only said, never touched)
 *   whoseIs()  one path: whose, what for, what an update and an uninstall do with it
 *   repair()   puts a missing or changed file of the app back from a copy with the right SHA-256, never from another one
 *   tidy()     moves what the owner said yes to into backup/tidy-<time>/ (an item to its right home); undoTidy() takes it back
 *
 * Nothing is deleted. The owner's settings, chats, memory, projects, models and unknown files are never moved. A changed
 * file in the source folder is his edit, not damage: only App\resources is held to hashes.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const contract = require("./friday-contract.cjs");
const { isIgnored, itemHash, readBuiltins } = require("./builtins-sync.cjs");
const { readJsonSafe, renameWithRetry, writeJsonSafe } = require("./safe-write.cjs");

const SCHEMA = 2;
/** What the last look saw: the version, the shipped items, and size and time of each file that was right. */
const RECORD_FILE = "system/own-files.json";
/** What the last update of this folder changed (scripts/update-summary.cjs writes it). */
const UPDATE_SUMMARY = "system/update-summary.json";
const JOURNAL = "journal.json";
const MAX_ROWS = 200;
const DAY_MS = 86_400_000;
/** A broken-off download may still go on for a while. */
const LEFT_OVER_MS = 7 * DAY_MS;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
const isPlain = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const slashed = (value) =>
  String(value).replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
const at = (root, rel) => path.join(root, ...rel.split("/"));

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
};
const lstat = (file) => {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
};
const entries = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** SHA-256 of the bytes, read in pieces: a model of many gigabytes never has to fit in memory. */
function fileSha(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (let got = 1; got > 0;) {
      got = fs.readSync(fd, buffer, 0, buffer.length, null);
      hash.update(buffer.subarray(0, got));
    }
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

/** Size and three pieces of a file: enough to look for duplicates, never enough to move one (tidy reads all of both). */
function sampleOf(file, size) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const piece = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
    for (const from of new Set([0, Math.floor((size - piece.length) / 2), size - piece.length]))
      hash.update(piece.subarray(0, fs.readSync(fd, piece, 0, piece.length, from)));
    return `${size}:${hash.digest("hex")}`;
  } finally {
    fs.closeSync(fd);
  }
}

/* ------------------------------------------------------------------ what FRIDAY ever shipped */

const lists = new Map();
/**
 * The names of every item FRIDAY ships or shipped, by segment ("skills/core": { "gst": ... }): the list of the source folder
 * when `root` is one (it is as new as the last update), else the one of this app.
 */
function releaseList(root) {
  const file = root ? path.join(root, "electron", "legacy-items.json") : "";
  const stat = file ? lstat(file) : null;
  if (!stat?.isFile()) return require("./legacy-items.json").shipped || {};
  const stamp = `${stat.size}:${stat.mtimeMs}`;
  const hit = lists.get(file);
  if (hit?.stamp === stamp) return hit.list;
  const read = readJson(file);
  const list = isPlain(read?.shipped) ? read.shipped : require("./legacy-items.json").shipped || {};
  if (lists.size > 20) lists.clear();
  lists.set(file, { stamp, list });
  return list;
}

/** Is this item, in a segment of hers, one FRIDAY brings or brought ("skills/core/gst")? His own there is misplaced. */
function isReleased(root, id) {
  const [tree, segment, ...rest] = String(id || "").split("/");
  // One that is a folder of its own in the table ("modules/repo-import").
  if (!rest.length)
    return contract.classOf(`${id}/`).path === `${id}/` && contract.isHers(`${id}/`);
  return own(releaseList(root)[`${tree}/${segment}`], rest.join("/"));
}

/** Is this released item as one of its versions was brought? The prints of `root` when it is a source folder, else the app's. */
function isAsReleased(root, id) {
  const [tree, segment, ...rest] = String(id).split("/");
  const known = releaseList(root)[`${tree}/${segment}`]?.[rest.join("/")] || "";
  const print = require("./legacy-items.cjs").printOf(tree, at(root, id));
  return Boolean(print) && known.split(" ").includes(`~${print}`);
}

/** Where an item of his goes that lies in a folder of hers. */
const HOME = {
  agents: "custom",
  skills: "custom",
  tools: "custom",
  modules: "custom",
  plugins: "installed",
  workflows: "saved",
};

/* ------------------------------------------------------------------ the installed app */

/**
 * The files of App\resources against the record of the build: { how, checked, rows, stamps }. `how`: "files" (each file),
 * "items" (a build from before that list: the six trees only), "none" (run from source: there is no installed app).
 */
function checkApp(appRoot, { deep = false, stamps = {}, sha = "" } = {}) {
  const built = readBuiltins(appRoot);
  if (!built.ok) return { how: "none", checked: 0, rows: [], stamps: {} };
  const manifest = readJson(path.join(appRoot, "builtins.json"));
  const rows = [];
  const next = {};
  const say = (name, state, why) =>
    rows.push({ path: name, where: "app", kind: "program", state, why, fix: "repair" });
  if (!isPlain(manifest?.files)) {
    for (const [, item] of built.byId) {
      const dir = at(appRoot, item.path);
      if (!lstat(dir)) say(item.path, "missing", "it came with this version and is gone");
      else if (deep || stamps.sha !== sha)
        try {
          if (itemHash(dir) !== item.sha256)
            say(item.path, "changed", "it is not as this version brought it");
        } catch {
          say(item.path, "changed", "it cannot be read");
        }
    }
    return { how: "items", checked: built.byId.size, rows, stamps: next };
  }
  let checked = 0;
  for (const [name, said] of Object.entries(manifest.files)) {
    checked += 1;
    const [bytes, hash] = String(said).split(" ");
    const file = at(appRoot, name);
    const stat = lstat(file);
    if (!stat?.isFile()) {
      say(name, "missing", "it came with this version and is gone");
      continue;
    }
    const stamp = `${stat.size}:${Math.round(stat.mtimeMs)}`;
    if (stat.size !== Number(bytes)) {
      say(name, "changed", "its size is not the one this version brought");
      continue;
    }
    // Read again only when it moved since it was last right, after an update, or when he asks for a full look.
    if (deep || stamps[name] !== stamp) {
      let same = false;
      try {
        same = fileSha(file) === hash;
      } catch {
        /* a file that cannot be read is not right */
      }
      if (!same) {
        say(name, "changed", "it is not as this version brought it");
        continue;
      }
    }
    next[name] = stamp;
  }
  return { how: "files", checked, rows, stamps: next };
}

/* ------------------------------------------------------------------ the FRIDAY folder */

/** Every item folder of one segment, flat manifests too. */
const itemsIn = (root, tree, segment) =>
  entries(path.join(root, tree, segment)).filter(
    (one) => !isIgnored(one.name) && !one.name.startsWith(".") && !one.isSymbolicLink(),
  );

function checkItems(root, appRoot, rows, counts) {
  const legacy = require("./legacy-items.cjs");
  const kinds = require("./capability-kinds.cjs");
  const { items: trusted } = require("./capability-trust.cjs").read(root);
  const state = readJsonSafe(path.join(root, "config", "capabilities.json")).value || {};
  for (const tree of Object.keys(HOME))
    for (const segment of entries(path.join(root, tree)).filter((one) => one.isDirectory()))
      for (const one of itemsIn(root, tree, segment.name)) {
        const id = `${tree}/${segment.name}/${one.name}`;
        const kind = contract.classOf(`${id}/`).kind;
        const dir = path.join(root, tree, segment.name, one.name);
        if (!one.isDirectory() || id === "plugins/data" || segment.name === "data") continue;
        if (kind === "shipped") {
          if (isReleased(root, id)) continue;
          if (own(trusted, id) || own(state.forks, id) || !kinds.manifestIn(dir, tree).manifest)
            continue;
          rows.push({
            path: id,
            where: "root",
            kind: "custom",
            state: "misplaced",
            why: `it is yours and lies between FRIDAY's own; its place is ${tree}/${HOME[tree]}`,
            fix: lstat(path.join(root, tree, HOME[tree], one.name)) ? "name" : "tidy",
            to: `${tree}/${HOME[tree]}/${one.name}`,
          });
        } else if (legacy.inFormerHome(id) && !own(trusted, id) && !own(state.forks, id)) {
          const ships = contract.shippedIdOf(id);
          const shipped = ships && appRoot ? at(appRoot, ships) : "";
          if (legacy.isLeftBehind(id, dir, shipped && lstat(shipped) ? shipped : ""))
            rows.push({
              path: id,
              where: "root",
              kind: "generated",
              state: "stale",
              why: "an older FRIDAY brought it here; the one of today has its own place",
              fix: "tidy",
            });
          else counts.his += 1;
        } else counts.his += 1;
      }
  // What plugins keep, for one that is not here.
  const known = new Set(
    ["core", "installed", "marketplace", "disabled", "sandbox", "updates"].flatMap((segment) => [
      ...itemsIn(root, "plugins", segment).map((one) => one.name.toLowerCase()),
      ...(appRoot ? itemsIn(appRoot, "plugins", segment) : []).map((one) => one.name.toLowerCase()),
    ]),
  );
  for (const one of itemsIn(root, "plugins", "data"))
    if (one.isDirectory() && !known.has(one.name.toLowerCase().replace(/^\w+__/, "")))
      if (!isEmptyDir(path.join(root, "plugins", "data", one.name)))
        rows.push({
          path: `plugins/data/${one.name}`,
          where: "root",
          kind: "data",
          state: "stray",
          why: "what a plugin kept that is not here any more; it is used again when the plugin comes back",
          fix: "name",
        });
}

/** Nothing but empty folders inside. */
function isEmptyDir(dir, depth = 0) {
  if (depth > 6) return false;
  const inside = (() => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
  })();
  return Boolean(
    inside?.every(
      (one) =>
        one.name === ".gitkeep" ||
        (one.isDirectory() &&
          !one.isSymbolicLink() &&
          isEmptyDir(path.join(dir, one.name), depth + 1)),
    ),
  );
}

const UNFINISHED = /\.(?:partial|part|tmp|swap|stale)$/i;
/** Folders in which only FRIDAY writes such names; in his own a "notes.part" is his. */
const HER_WORK = [
  "",
  "config",
  "database",
  "state",
  "models",
  "downloads",
  "updates",
  "installer/installers",
];
/**
 * Where the same file twice is only in the way, and how many folders down a file still stands for itself. Deeper it is a
 * part of something (an unpacked archive, a voice with its own settings file) that would be broken without it. Never
 * inside a project, a model or a safety copy.
 */
const TWICE = {
  "library/items": 3,
  "library/imported": 1,
  assets: 1,
  voices: 0,
  resources: 1,
  downloads: 0,
  updates: 1,
  "installer/installers": 0,
};
const MAX_FILES = 20_000;

function checkRoot(root, rows, counts, { now }) {
  const isSource = Boolean(lstat(path.join(root, "electron", "main.cjs")));
  for (const one of entries(root)) {
    const rel = one.isDirectory() ? `${one.name}/` : one.name;
    const row = contract.classOf(rel);
    if (row.kind === "unknown") {
      counts.unknown += 1;
      rows.push({
        path: one.name,
        where: "root",
        kind: "unknown",
        state: "unknown",
        why: "FRIDAY did not make it, so it is yours; no update and no tidying touches it",
        fix: "name",
      });
    } else if (row.retired && one.isDirectory() && isEmptyDir(path.join(root, one.name)))
      rows.push({
        path: one.name,
        where: "root",
        kind: "generated",
        state: "stale",
        why: "an empty folder of an older FRIDAY",
        fix: "tidy",
      });
  }
  for (const folder of HER_WORK)
    for (const one of entries(folder ? at(root, folder) : root)) {
      if (!one.isFile() || !UNFINISHED.test(one.name)) continue;
      const rel = folder ? `${folder}/${one.name}` : one.name;
      const age = now - (lstat(at(root, rel))?.mtimeMs ?? now);
      if (contract.classOf(rel).kind === "unknown" || age < LEFT_OVER_MS) continue;
      rows.push({
        path: rel,
        where: "root",
        kind: "generated",
        state: "stale",
        why: `a file that was never finished, ${Math.floor(age / DAY_MS)} days old`,
        fix: "tidy",
      });
    }
  const waiting = entries(path.join(root, "updates", "unsorted")).length;
  if (waiting)
    rows.push({
      path: "updates/unsorted",
      where: "root",
      kind: "download",
      state: "stray",
      why: `${waiting} import${waiting === 1 ? "" : "s"} FRIDAY could not place; say what ${waiting === 1 ? "it is" : "they are"}`,
      fix: "name",
    });
  // A second folder of one thing under an older name ("tmp" beside "temporary"). In a source folder some are source.
  if (!isSource)
    for (const [name, older] of Object.entries(contract.legacyAliases()))
      for (const second of older)
        if (
          second.toLowerCase() !== name.toLowerCase() &&
          lstat(path.join(root, name))?.isDirectory() &&
          lstat(path.join(root, second))?.isDirectory() &&
          !rows.some((row) => row.path.toLowerCase() === second.toLowerCase() && row.fix === "tidy")
        ) {
          const known = rows.findIndex((row) => row.path === second);
          if (known >= 0) rows.splice(known, 1);
          rows.push({
            path: second,
            where: "root",
            kind: "unknown",
            state: "duplicate",
            why: `an older name of ${name}, beside it; look what is in both before you put them together`,
            fix: "name",
          });
        }
}

const isSameFile = (one, other) => {
  try {
    return fs.realpathSync.native(one) === fs.realpathSync.native(other);
  } catch {
    return false;
  }
};

/** The same file twice, in the places where files come in. The first of a group is the one that stays. */
function checkTwice(root, rows) {
  const bySize = new Map();
  let seen = 0;
  const walk = (rel, rank, down) => {
    for (const one of entries(at(root, rel))) {
      if (seen > MAX_FILES || one.isSymbolicLink() || isIgnored(one.name)) continue;
      const name = `${rel}/${one.name}`;
      if (one.isDirectory()) {
        if (down > 0) walk(name, rank, down - 1);
        continue;
      }
      // The text FRIDAY reads out of a Library file lies beside it.
      if (!one.isFile() || UNFINISHED.test(one.name) || one.name === "extract.txt") continue;
      const kind = contract.classOf(name).kind;
      if (!["custom", "download", "install"].includes(kind)) continue;
      const stat = lstat(at(root, name));
      seen += 1;
      if (stat && stat.size >= 1024)
        bySize.set(stat.size, [
          ...(bySize.get(stat.size) || []),
          {
            name,
            size: stat.size,
            time: stat.mtimeMs,
            rank,
          },
        ]);
    }
  };
  Object.entries(TWICE).forEach(([top, down], rank) => walk(top, rank, down));
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    const groups = new Map();
    for (const file of same)
      try {
        const key = sampleOf(at(root, file.name), file.size);
        groups.set(key, [...(groups.get(key) || []), file]);
      } catch {
        /* a file that is in use is looked at next time */
      }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const [first, ...others] = group.sort(
        (a, b) => a.rank - b.rank || a.time - b.time || a.name.length - b.name.length,
      );
      for (const other of others) {
        // Two folders can be one (a junction to a bigger drive): then it is the only copy.
        if (isSameFile(at(root, other.name), at(root, first.name))) continue;
        rows.push({
          path: other.name,
          where: "root",
          kind: contract.classOf(other.name).kind,
          state: "duplicate",
          why: other.name.startsWith("library/items/")
            ? `the same file as ${first.name}; remove one of them on the Library page`
            : `the same file as ${first.name}`,
          // The Library keeps a list of its files, so only its own page takes one away.
          fix: other.name.startsWith("library/items/") ? "name" : "tidy",
          same: first.name,
          bytes: other.size,
        });
      }
    }
  }
}

/* ------------------------------------------------------------------ the report */

const nameOfItem = (appRoot, item) => {
  const dir = at(appRoot, item.path);
  for (const name of [
    "manifest.json",
    "skill.json",
    "tool.json",
    "plugin.json",
    "agent.json",
    "workflow.json",
    "module.json",
  ]) {
    const said = readJson(path.join(dir, name))?.name;
    if (typeof said === "string" && said.trim()) return said.trim();
  }
  return item.id.split("/").pop();
};

/** What came, changed and went between two versions of the shipped items. */
function changesBetween(before, now) {
  const out = { added: [], updated: [], removed: [] };
  const home = (id) => contract.shippedIdOf(id) || id;
  const old = Object.fromEntries(Object.entries(before).map(([id, row]) => [home(id), row]));
  for (const [id, [sha, name]] of Object.entries(now)) {
    if (!own(old, id)) out.added.push({ id, name });
    else if (old[id][0] !== sha) out.updated.push({ id, name });
  }
  for (const [id, [, name]] of Object.entries(old))
    if (!own(now, id)) out.removed.push({ id, name });
  return out;
}

/** The last `update:root` of this folder in short: { folderUpdate }, or {} when none was made or it was taken back. */
function folderUpdate(root) {
  const said = readJson(at(root, UPDATE_SUMMARY));
  if (!isPlain(said?.items) || said.undone) return {};
  const names = (list) =>
    (Array.isArray(list) ? list : []).map((id) => String(id).split("/").pop());
  return {
    folderUpdate: {
      at: Date.parse(said.at) || 0,
      from: String(said.version?.from || ""),
      to: String(said.version?.to || ""),
      files: said.files || {},
      added: names(said.items.added),
      updated: names(said.items.changed),
      removed: names(said.items.removed),
      edits: (said.stayed?.edits || []).length,
      replacedEdits: (said.stayed?.replacedEdits || []).concat(said.stayed?.sameName || []),
    },
  };
}

const ORDER = ["missing", "changed", "misplaced", "stale", "duplicate", "stray", "unknown"];

/**
 * Looks at the folder and answers with the report. Reads only, apart from its own record (`write: false` leaves that too).
 * `deep` reads every file of the app again; without it only what moved since the last look, and all after an update.
 */
function report({
  root,
  appRoot = "",
  version = "",
  deep = false,
  now = Date.now(),
  write = true,
} = {}) {
  if (!root || !lstat(root)?.isDirectory())
    return { schema: SCHEMA, ok: false, error: "no FRIDAY folder" };
  const recordFile = at(root, RECORD_FILE);
  const record = readJson(recordFile) || {};
  const built = appRoot ? readBuiltins(appRoot) : { ok: false };
  const sha = built.ok ? built.sha256 : "";
  const updated = Boolean(sha && record.sha && record.sha !== sha);
  const rows = [];
  const counts = { checked: 0, his: 0, unknown: 0 };
  const app = appRoot
    ? checkApp(appRoot, {
        deep: deep || updated,
        stamps: isPlain(record.stamps) ? record.stamps : {},
        sha,
      })
    : { how: "none", checked: 0, rows: [], stamps: {} };
  counts.checked = app.checked;
  rows.push(...app.rows);
  // One part of the look that fails is said, and the others still answer.
  const notes = [];
  for (const [what, look] of [
    ["items", () => checkItems(root, appRoot, rows, counts)],
    ["folders", () => checkRoot(root, rows, counts, { now })],
    ["duplicates", () => checkTwice(root, rows)],
  ])
    try {
      look();
    } catch (error) {
      notes.push(`${what} could not be read: ${error?.message || error}`);
    }
  let items = isPlain(record.items) ? record.items : {};
  let update = isPlain(record.update) ? record.update : null;
  if (built.ok && (updated || !Object.keys(items).length)) {
    const next = Object.fromEntries(
      [...built.byId.values()].map((item) => [
        item.id,
        [String(item.sha256).slice(0, 16), nameOfItem(appRoot, item)],
      ]),
    );
    if (updated)
      update = {
        from: String(record.version || ""),
        to: String(version),
        at: now,
        ...changesBetween(items, next),
      };
    items = next;
  }
  rows.sort(
    (a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.path.localeCompare(b.path),
  );
  for (const state of ORDER) counts[state] = rows.filter((row) => row.state === state).length;
  if (write)
    try {
      writeJsonSafe(
        recordFile,
        {
          schema: 1,
          version: String(version),
          sha,
          stamps: { ...app.stamps, ...(app.how === "items" && !app.rows.length ? { sha } : {}) },
          items,
          update,
        },
        0,
      );
    } catch {
      notes.push(
        "the record of this look could not be written; the next one reads every file again",
      );
    }
  return {
    schema: SCHEMA,
    ok: counts.missing + counts.changed === 0,
    at: now,
    version: String(version),
    how: app.how,
    deep: Boolean(deep || updated),
    counts,
    rows: rows.slice(0, MAX_ROWS),
    ...(rows.length > MAX_ROWS ? { more: rows.length - MAX_ROWS } : {}),
    ...(update ? { update } : {}),
    ...folderUpdate(root),
    ...(notes.length ? { notes } : {}),
    lastTidy: lastTidy(root),
  };
}

/** The line of Doctor. Only a file of FRIDAY's own that is missing or changed is a problem. */
function doctorRow(seen) {
  const row = { id: "own-files", label: "FRIDAY's own files", optional: true, required: false };
  if (!seen?.counts) return { ...row, ok: true, detail: "not checked yet" };
  const { missing, changed, checked, misplaced, stale, duplicate } = seen.counts;
  if (missing + changed) {
    const names = seen.rows
      .filter((one) => /^(?:missing|changed)$/.test(one.state))
      .map((one) => one.path);
    return {
      ...row,
      ok: false,
      detail: `${missing} missing, ${changed} changed of ${checked}: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}. Say "repair your files"`,
    };
  }
  const loose = misplaced + stale + duplicate;
  return {
    ...row,
    ok: true,
    detail: `${seen.how === "none" ? "run from source, so Git or the updater checks them" : `${checked} ${seen.how === "files" ? "files" : "items"} as this version brought them`}${loose ? `; ${loose} thing${loose === 1 ? "" : "s"} to tidy` : ""}`,
  };
}

/** One notice about what is new since the last look, or null: her own files first, then what can be tidied. */
function noticeOf(news = []) {
  const broken = news.filter((row) => row.fix === "repair");
  const loose = news.filter((row) => row.fix === "tidy");
  const few = (rows) =>
    `${rows
      .slice(0, 3)
      .map((row) => row.path)
      .join(", ")}${rows.length > 3 ? ` and ${rows.length - 3} more` : ""}`;
  if (broken.length)
    return {
      title: `${broken.length} of my own files ${broken.length === 1 ? "is" : "are"} missing or changed`,
      body: `${few(broken)}. Say "repair your files", or open the page Folders.`,
    };
  if (loose.length)
    return {
      title: `${loose.length} ${loose.length === 1 ? "thing" : "things"} in my folder can be tidied`,
      body: `${few(loose)}. Say "tidy your folder", or open the page Folders. Nothing moves before your yes.`,
    };
  return null;
}

/**
 * The files of a list of changes that are not exactly as the last `update:root` laid them down. What an update brought is no
 * change of the owner's or of FRIDAY's own that somebody has to look at.
 */
function notFromUpdate(root, changes) {
  const files = readJson(at(root, "system/update-archive.json"))?.files;
  if (!isPlain(files)) return changes;
  return changes.filter(({ path: name }) => {
    if (!own(files, name)) return true;
    try {
      return fileSha(at(root, name)) !== files[name];
    } catch {
      return true;
    }
  });
}

/* ------------------------------------------------------------------ whose is this */

/** The path inside the root, or null when it leads out of it. */
function relOf(root, asked) {
  const text = String(asked || "")
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "");
  if (!text || text.includes("\0")) return null;
  const isWindows = /^[a-z]:[\\/]/i.test(text);
  const isAbsolute = isWindows || path.isAbsolute(text);
  if (!isAbsolute) {
    const rel = slashed(path.posix.normalize(slashed(text)));
    return rel.startsWith("..") ? null : rel === "." ? "" : rel;
  }
  const base = slashed(root).toLowerCase();
  const full = slashed(text);
  if (full.toLowerCase() === base) return "";
  return full.toLowerCase().startsWith(`${base}/`) ? full.slice(base.length + 1) : null;
}

/** Whose one path is and what happens to it: from the table, with what the disk says. */
function whoseIs({ root, appRoot = "" }, asked) {
  const rel = relOf(root, asked);
  if (rel === null) return { ok: true, inside: false, path: String(asked || "") };
  const stat = lstat(rel ? at(root, rel) : root);
  const isDir = stat ? stat.isDirectory() : /[\\/]$/.test(String(asked));
  if (!rel) return { ok: true, inside: true, path: "", exists: Boolean(stat), root: true };
  let row = contract.classOf(isDir ? `${rel}/` : rel);
  const [tree, segment, item] = rel.split("/");
  let note = "";
  if (row.kind === "shipped" && item && own(HOME, tree)) {
    const id = `${tree}/${segment}/${item}`;
    if (!isReleased(root, id) && stat) {
      row = { ...row, kind: "custom", about: "an item of yours between FRIDAY's own" };
      note = `misplaced:${tree}/${HOME[tree]}`;
    }
  } else if (row.kind === "custom" && item && own(HOME, tree)) {
    const legacy = require("./legacy-items.cjs");
    const id = `${tree}/${segment}/${item}`;
    const ships = contract.shippedIdOf(id);
    if (stat && legacy.isLeftBehind(id, at(root, id), ships && appRoot ? at(appRoot, ships) : ""))
      note = "left-behind";
  }
  const kind = contract.KINDS[row.kind];
  const source = Boolean(lstat(path.join(root, "electron", "main.cjs")));
  const line = note.startsWith("misplaced:") ? `${note.slice(10)}/` : row.path || "*";
  const words = (phase) =>
    contract.phaseTable(phase, { source }).find((one) => one.path === line)?.words || "";
  return {
    ok: true,
    inside: true,
    path: rel,
    exists: Boolean(stat),
    folder: isDir,
    kind: row.kind,
    hers: Boolean(kind.hers),
    label: kind.label,
    about: row.about,
    place: row.path || "",
    update: words("update"),
    uninstallKeep: words("uninstall-keep"),
    backup: Boolean(kind.backup) && row.store !== false,
    ...(isDir && contract.sharedParts(rel) ? { both: contract.sharedParts(rel) } : {}),
    ...(note ? { note } : {}),
  };
}

const BOTH_TITLE =
  "FRIDAY's own and yours side by side: put yours into the folder custom, installed or saved in it";
/** The map of the folder for people: the folders of PATHS, and which of them are here now. */
const mapOf = (root) =>
  contract.folderMap("owner").map((row) => ({
    path: row.path,
    label: contract.sharedParts(row.path) ? "FRIDAY's and yours" : row.label,
    title: contract.sharedParts(row.path) ? BOTH_TITLE : row.title,
    about: row.about,
    here: Boolean(lstat(at(root, row.path.replace(/\/$/, "")))),
  }));

/* ------------------------------------------------------------------ repair */

const stampOf = (now) =>
  new Date(now)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "")
    .replace("T", "-");

/** Where the source folder may keep a file of App\resources; its SHA-256 says whether it is the one. */
const sourceNames = (name) => [name, `resources/${name}`, `public/${name}`];

/** The Setup of exactly this version in the FRIDAY folder, or "". */
function setupOf(root, version) {
  const dir = at(root, "installer/installers");
  const found = entries(dir).find(
    (one) =>
      one.isFile() &&
      /\.exe$/i.test(one.name) &&
      /setup/i.test(one.name) &&
      one.name.split(/[^\d.]+/).some((part) => part.replace(/\.$/, "") === version),
  );
  return version && found ? `installer/installers/${found.name}` : "";
}

/**
 * Puts missing and changed files of the installed app back: only from the source folder, only bytes with the SHA-256 the
 * build recorded, and a changed file is kept in backup/ first. What has no such copy is named with the way that is left.
 */
function repair({ root, appRoot, version = "", now = Date.now() }) {
  const manifest = readJson(path.join(appRoot || "", "builtins.json"));
  if (!isPlain(manifest?.files))
    return {
      ok: false,
      repaired: [],
      left: [],
      error: "this FRIDAY has no list of its own files; run Setup again",
    };
  const { rows } = checkApp(appRoot, { deep: true });
  const repaired = [];
  const left = [];
  const keep = at(root, `backup/repair-${stampOf(now)}`);
  for (const row of rows) {
    const hash = String(manifest.files[row.path]).split(" ")[1];
    const target = at(appRoot, row.path);
    const partial = `${target}.partial`;
    try {
      const from = sourceNames(row.path)
        .map((name) => at(root, name))
        .find(
          (file) =>
            lstat(file)?.isFile() &&
            path.resolve(file) !== path.resolve(target) &&
            fileSha(file) === hash,
        );
      if (!from) {
        left.push({ path: row.path, why: "no copy with the right content is on this PC" });
        continue;
      }
      if (lstat(target)?.isFile()) {
        const saved = path.join(keep, ...row.path.split("/"));
        fs.mkdirSync(path.dirname(saved), { recursive: true });
        fs.copyFileSync(target, saved);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(from, partial);
      if (fileSha(partial) !== hash) {
        left.push({ path: row.path, why: "the copy did not arrive whole" });
        continue;
      }
      renameWithRetry(partial, target);
      repaired.push(row.path);
    } catch (error) {
      left.push({
        path: row.path,
        why: `Windows did not let me write it (${error?.code || error?.message})`,
      });
    } finally {
      try {
        fs.rmSync(partial, { force: true });
      } catch {
        /* the next repair writes over it */
      }
    }
  }
  return {
    ok: left.length === 0,
    repaired,
    left,
    setup: left.length ? setupOf(root, version) : "",
  };
}

/* ------------------------------------------------------------------ tidy, and its way back */

const TIDY = /^tidy-\d{8}-\d{6}(?:-\d+)?$/;
const journalsOf = (root) =>
  entries(path.join(root, "backup"))
    .filter((one) => one.isDirectory() && TIDY.test(one.name))
    .map((one) => one.name)
    .sort()
    .reverse();
/** The last tidying that can still be taken back: { id, at, moved }. */
function lastTidy(root) {
  for (const id of journalsOf(root)) {
    const read = readJson(path.join(root, "backup", id, JOURNAL));
    if (read && !read.undone && Array.isArray(read.moves))
      return { id, at: read.at, moved: read.moves.length };
  }
  return null;
}

const isEqual = (one, other) =>
  lstat(one).isDirectory() === lstat(other).isDirectory() &&
  (lstat(one).isDirectory() ? itemHash(one) === itemHash(other) : fileSha(one) === fileSha(other));

/** A plain move inside the root; onto another drive (a folder that is a link) as copy, compare, remove. */
function moveTo(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    renameWithRetry(from, to);
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
    // Under another name until it is whole, so a cut never leaves half a copy that Undo takes for something new.
    const partial = `${to}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    fs.cpSync(from, partial, { recursive: true, preserveTimestamps: true });
    if (!isEqual(from, partial))
      throw new Error("the copy is not the same as the original", { cause: error });
    renameWithRetry(partial, to);
    fs.rmSync(from, { recursive: true, force: true });
  }
}

/** Is the reason of a row still true at this moment? A duplicate is compared byte for byte here. */
function stillSo(root, row, now) {
  if (!lstat(at(root, row.path))) return "it is not there any more";
  if (row.state === "duplicate") {
    const [one, other] = [row.path, row.same].map((name) => at(root, name));
    if (!lstat(other)?.isFile())
      return `${row.same} is not there any more, so this is the only one`;
    if (isSameFile(one, other)) return `it is ${row.same} itself, seen through a link`;
    return fileSha(one) === fileSha(other) ? "" : `it is not the same as ${row.same}`;
  }
  if (row.state === "stale" && UNFINISHED.test(row.path))
    return now - lstat(at(root, row.path)).mtimeMs >= LEFT_OVER_MS ? "" : "it is in use again";
  return "";
}

/**
 * Carries out what the owner said yes to. `paths` are rows of a report with `fix: "tidy"`; the folder is looked at again, so
 * a path that is not on that list is never moved. The journal stands before the first move; Undo reads the disk, so a run
 * that was cut in the middle is taken back as well. `onItem(from, to)` lets the switches of an item follow it.
 */
function tidy({
  root,
  appRoot = "",
  version = "",
  paths = null,
  now = Date.now(),
  onItem = () => {},
} = {}) {
  const seen = report({ root, appRoot, version, now, write: false });
  const wanted = paths ? new Set(paths.map((name) => slashed(name))) : null;
  const picked = (seen.rows || []).filter(
    (row) => row.fix === "tidy" && row.where === "root" && (!wanted || wanted.has(row.path)),
  );
  const left = [...(wanted || [])]
    .filter((name) => !picked.some((row) => row.path === name))
    .map((name) => ({ path: name, why: "it is not on the list any more" }));
  let id = `tidy-${stampOf(now)}`;
  for (let n = 2; lstat(path.join(root, "backup", id)); n += 1) id = `tidy-${stampOf(now)}-${n}`;
  const moves = [];
  for (const row of picked) {
    let why = "";
    try {
      why = stillSo(root, row, now);
    } catch (error) {
      why = `it is in use (${error?.code || error?.message})`;
    }
    if (why) left.push({ path: row.path, why });
    else
      moves.push({
        from: row.path,
        to: row.to || `backup/${id}/files/${row.path}`,
        state: row.state,
      });
  }
  if (!moves.length) return { ok: left.length === 0, id: "", moved: [], left };
  const file = path.join(root, "backup", id, JOURNAL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonSafe(file, { schema: 1, at: now, version: String(version), moves });
  const moved = [];
  for (const move of moves)
    try {
      if (lstat(at(root, move.to))) throw new Error(`${move.to} exists already`);
      moveTo(at(root, move.from), at(root, move.to));
      moved.push(move);
      if (move.state === "misplaced") onItem(move.from, move.to);
    } catch (error) {
      left.push({ path: move.from, why: `it stayed (${error?.code || error?.message})` });
    }
  return { ok: left.length === 0, id, moved, left };
}

/** Takes a tidying back, the last one by default. What lies in the old place by now is never written over. */
function undoTidy({ root, id = "", onItem = () => {} } = {}) {
  const which = id || lastTidy(root)?.id || "";
  if (!TIDY.test(which))
    return { ok: false, back: [], left: [], error: "there is no tidying to take back" };
  const file = path.join(root, "backup", which, JOURNAL);
  const journal = readJson(file) || readJson(`${file}.bak`);
  if (!Array.isArray(journal?.moves))
    return { ok: false, back: [], left: [], error: "the record of that tidying cannot be read" };
  const back = [];
  const left = [];
  let waits = false;
  for (const { from, to, state } of [...journal.moves].reverse()) {
    // Only names inside the root, whatever the file says.
    if ([from, to].some((name) => relOf(root, name) !== name || !name)) continue;
    const [home, now] = [at(root, from), at(root, to)];
    if (!lstat(now)) {
      if (!lstat(home)) left.push({ path: from, why: "its copy is gone" });
      continue;
    }
    try {
      if (lstat(home)) {
        // A move onto another drive that was cut before the original went: it is where it belongs.
        if (isEqual(home, now)) continue;
        throw new Error("there is something new in its place");
      }
      moveTo(now, home);
      back.push(from);
      if (state === "misplaced") onItem(to, from);
    } catch (error) {
      waits = true;
      left.push({ path: from, why: `it stayed in ${to} (${error?.code || error?.message})` });
    }
  }
  // What is gone from backup/ by his own hand never comes back: it must not hold up the tidying before this one.
  if (!waits) writeJsonSafe(file, { ...journal, undone: Date.now() });
  return { ok: left.length === 0, id: which, back, left };
}

module.exports = {
  SCHEMA,
  RECORD_FILE,
  HOME,
  releaseList,
  isReleased,
  isAsReleased,
  checkApp,
  changesBetween,
  report,
  doctorRow,
  noticeOf,
  notFromUpdate,
  whoseIs,
  mapOf,
  repair,
  tidy,
  undoTidy,
  lastTidy,
};
