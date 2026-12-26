"use strict";
/**
 * FRIDAY - the files she shipped once and does not ship any more (scripts/retired-files.json), by name and content.
 *
 * An update moves such a file out of the FRIDAY folder. With the record of the last update it knows them; without one (a
 * folder unpacked from a zip and never updated) nothing on the disk tells a file of FRIDAY's that went from a file of the
 * owner's with a name of its own. This list does: only a file whose name AND content FRIDAY once shipped is hers, every
 * other one is his and stays. The list comes with the new version, so the update reads the one in the archive it lays down.
 *
 *   node scripts/retired-files.cjs           says what is missing in the list
 *   node scripts/retired-files.cjs --write   adds it, from the Git history (needs a full clone)
 *
 * The same run writes electron/seed-prints.json: every version of the default files the installed app copies into config/,
 * oldest first. `npm run arrange` calls it where the history is at hand.
 *
 * A name is never taken off the list. A name in a place of the owner's is never on it: no update moves anything there.
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const FILE = "scripts/retired-files.json";
/** The two files the installed app copies into config/, with every version there was (electron/config-seed.cjs). */
const SEEDS = ["kernel.yaml", "models.yaml"];
// In an installed app this file lies in resources/scripts and electron/ in app.asar: the engine knows the way.
const { electronModule } = require("./update-root.cjs");
const { PRINT_LENGTH, PRINTS_FILE, printOf, withLf } = electronModule("config-seed.cjs");

/** { "path": ["print", ...] } of a folder's list; {} when it has none. */
function readRetired(root) {
  try {
    const { folders } = JSON.parse(fs.readFileSync(path.join(root, ...FILE.split("/")), "utf8"));
    const out = {};
    for (const [folder, files] of Object.entries(folders))
      for (const [name, prints] of Object.entries(files))
        out[folder + name] = String(prints).split("~").filter(Boolean);
    return out;
  } catch {
    return {};
  }
}

/** Is `file`, found at the root-relative path `rel`, one FRIDAY shipped there once and nobody changed? */
function isRetired(list, rel, file) {
  const prints = Object.prototype.hasOwnProperty.call(list, rel) ? list[rel] : null;
  if (!prints) return false;
  try {
    const data = fs.readFileSync(file);
    return prints.includes(printOf(data)) || prints.includes(printOf(withLf(data)));
  } catch {
    return false;
  }
}

/** The files Git tracks now (`here`) and the history as `rows` of { rel, prints }, oldest first; throws in a folder without the whole history. */
function historyOf(root) {
  const git = (...args) => {
    const run = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true,
    });
    if (run.status !== 0) throw new Error(run.stderr || String(run.error || "git failed"));
    return run.stdout;
  };
  if (git("rev-parse", "--is-shallow-repository").trim() === "true")
    throw new Error("This clone is shallow: run git fetch --unshallow first.");
  const here = new Set(git("ls-files", "-z").split("\0"));
  const rows = [];
  const log = git(
    "log",
    "--reverse",
    "--no-renames",
    "--raw",
    "--no-abbrev",
    "--format=",
    "HEAD",
    "--tags",
  );
  for (const line of log.split("\n")) {
    const hit = /^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) \w\t(.+)$/.exec(line);
    if (hit) rows.push({ rel: hit[3], prints: [hit[1], hit[2]].filter((id) => !/^0+$/.test(id)) });
  }
  for (const row of rows) row.prints = row.prints.map((id) => id.slice(0, PRINT_LENGTH));
  return { here, rows };
}

/** Every version of every file the history held and today's tree does not, in the places that are FRIDAY's. */
function retiredIn({ here, rows }) {
  const { classOf } = electronModule("friday-contract.cjs");
  const found = {};
  for (const { rel, prints } of rows) {
    if (here.has(rel) || classOf(rel).floor) continue;
    for (const print of prints) (found[rel] ||= new Set()).add(print);
  }
  return found;
}

/**
 * { "kernel.yaml": "~print~print" }, oldest first, the one on the disk last. What the record names already stays in its
 * place: a merge that joins many commits into one takes their versions out of the history, not off the PCs that have them.
 */
function seedPrints(root, { rows }, recorded = {}) {
  const out = {};
  for (const name of SEEDS) {
    const list = [
      ...new Set([
        ...String(recorded[name] || "")
          .split("~")
          .filter(Boolean),
        ...rows.filter((row) => row.rel === `config/${name}`).flatMap((row) => row.prints),
      ]),
    ];
    const now = printOf(withLf(fs.readFileSync(path.join(root, "config", name))));
    out[name] = `~${[...list.filter((print) => print !== now), now].join("~")}`;
  }
  return out;
}

/** The prints of the two default files as they should stand: { file, want, differs }. `history` with no rows reads no Git. */
function seedState(root, history = { rows: [] }) {
  const file = path.join(root, "electron", PRINTS_FILE);
  const written = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}";
  const want = `${JSON.stringify(seedPrints(root, history, JSON.parse(written)), null, 2)}\n`;
  return { file, want, differs: written.replace(/\r\n/g, "\n") !== want };
}

/** The list with every version the history holds: { listed, added }. Throws in a folder without the whole history. */
function listOf(root, history = historyOf(root)) {
  const listed = readRetired(root);
  let added = 0;
  for (const [rel, prints] of Object.entries(retiredIn(history)))
    for (const print of prints)
      if (!(listed[rel] ||= []).includes(print)) {
        listed[rel].push(print);
        added += 1;
      }
  return { listed, added };
}

function main(argv = process.argv.slice(2), root = path.resolve(__dirname, "..")) {
  const history = historyOf(root);
  const { file: seedFile, want: seeds, differs: seedsDiffer } = seedState(root, history);
  const { listed, added } = listOf(root, history);
  if (!argv.includes("--write")) {
    process.stdout.write(
      added || seedsDiffer
        ? `${FILE}: ${added} missing${seedsDiffer ? `, electron/${PRINTS_FILE} is old` : ""}; run node scripts/retired-files.cjs --write\n`
        : `${FILE}: complete\n`,
    );
    return added || seedsDiffer ? 1 : 0;
  }
  if (seedsDiffer) fs.writeFileSync(seedFile, seeds);
  if (!added) return 0;
  const folders = {};
  for (const rel of Object.keys(listed).sort()) {
    const cut = rel.lastIndexOf("/") + 1;
    // "~" stands before a print, so that no secret scan takes one beside a word like "keys" for a key.
    (folders[rel.slice(0, cut)] ||= {})[rel.slice(cut)] = `~${listed[rel].join("~")}`;
  }
  const note =
    "Files FRIDAY shipped once: name and Git id of each version (scripts/retired-files.cjs).";
  fs.writeFileSync(
    path.join(root, ...FILE.split("/")),
    `${JSON.stringify({ note, folders }, null, 2)}\n`,
  );
  process.stdout.write(`${FILE}: ${added} added, ${Object.keys(listed).length} files\n`);
  return 0;
}

module.exports = { FILE, printOf, readRetired, isRetired, seedPrints, seedState, listOf, main };

if (require.main === module) process.exitCode = main();
