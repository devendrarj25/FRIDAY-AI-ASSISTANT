#!/usr/bin/env node
/**
 * FRIDAY · the fingerprints of every item she ever shipped (electron/legacy-items.json, read by electron/legacy-items.cjs).
 *
 * An update knows its own old copy of an item by its print, also years later and in a folder without history, so every
 * version of an item has to be in the list before it is changed. `npm run arrange` adds the items of today, and
 * `npm run arrange:check` fails while one is missing. Nothing is ever taken out.
 *
 *   node scripts/item-prints.cjs --write             adds the items of today
 *   node scripts/item-prints.cjs --history <ref...>  adds every version the history of these refs holds (needs the full clone)
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { TREES, shippedIdOf } = require("../electron/friday-contract.cjs");
const { printOf } = require("../electron/legacy-items.cjs");

const ROOT = path.resolve(__dirname, "..");
const FILE = "electron/legacy-items.json";
/** The capability trees; `models` holds no item. */
const ITEM_TREES = Object.keys(TREES).filter((tree) => tree !== "models");
const GONE_HOME = "modules/ai/";

const sorted = (object) =>
  Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** `record` with the print of the item `id` in it; the list of the place it lay in (legacy-items.cjs printsAt). */
function add(record, id, print) {
  if (!print) return;
  const [tree, segment, ...rest] = id.split("/");
  const place = `${tree}/${segment}`;
  const former = shippedIdOf(id) || id.startsWith(GONE_HOME);
  const list = former ? record[tree] : (record.shipped[place] ||= {});
  const name = rest.join("/");
  const known = Object.prototype.hasOwnProperty.call(list, name) ? list[name].split(" ") : [];
  if (!known.includes(`~${print}`)) list[name] = [...known, `~${print}`].join(" ");
}

/** The text of the record, its names in order. */
function render(record) {
  const out = { ...record };
  for (const tree of ["skills", "plugins", "workflows", "modules"])
    out[tree] = sorted(record[tree]);
  out.shipped = sorted(
    Object.fromEntries(Object.entries(record.shipped).map(([at, list]) => [at, sorted(list)])),
  );
  return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * The record with the prints of the items of today: those of `root` whose folder holds a file `files` names (the tracked
 * files), so an item of the owner's between hers is never written down as hers.
 */
function withItemsOfToday(text, { root = ROOT, files }) {
  const record = JSON.parse(text);
  const { scanRoot } = require("../electron/capabilities.cjs");
  const folders = new Set(files.map((file) => file.split("/").slice(0, 3).join("/")));
  for (const item of scanRoot(root, "app", [root], { shippedOnly: true })) {
    const at = path.relative(root, item.path).split(path.sep).join("/");
    if (!ITEM_TREES.includes(item.tree) || !folders.has(at.split("/").slice(0, 3).join("/")))
      continue;
    add(record, at, printOf(item.tree, item.path));
  }
  return render(record);
}

const isManifest = (tree, name) =>
  TREES[tree].names.includes(name) || (tree === "skills" && name.toLowerCase() === "skill.md");

/** Every version of every item in the history of `refs`: Map "<id>\n<its files>" -> [id, [[file, blob]]]. */
function versionsIn(refs, git) {
  const found = new Map();
  const commits = git(["log", "--format=%H", ...refs, "--", ...ITEM_TREES]).split("\n");
  for (const commit of new Set([...commits, ...refs])) {
    if (!commit) continue;
    const rows = git(["ls-tree", "-r", "-z", "--full-tree", commit, "--", ...ITEM_TREES])
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [facts, file] = line.split("\t");
        return [file, facts.split(" ")[2]];
      });
    const items = new Set();
    for (const [file] of rows) {
      const parts = file.split("/");
      if (parts.length > 3 && isManifest(parts[0], parts.at(-1)) && parts[1] !== "manifests")
        items.add(parts.slice(0, -1).join("/"));
    }
    const held = new Map();
    for (const [file, blob] of rows) {
      const parts = file.split("/");
      for (let i = 3; i < parts.length; i += 1) {
        const id = parts.slice(0, i).join("/");
        if (!items.has(id)) continue;
        if (!held.has(id)) held.set(id, []);
        held.get(id).push([parts.slice(i).join("/"), blob]);
        break;
      }
    }
    for (const [id, files] of held) found.set(`${id}\n${files.join("\n")}`, [id, files]);
  }
  return [...found.values()];
}

/** The record with every version of the history in it. */
function withHistory(text, refs, { root = ROOT } = {}) {
  const run = (args, input) => {
    const result = spawnSync("git", args, { cwd: root, input, maxBuffer: 1024 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
    return result.stdout;
  };
  const record = JSON.parse(text);
  const versions = versionsIn(refs, (args) => run(args).toString("utf8"));
  const blobs = [...new Set(versions.flatMap(([, files]) => files.map(([, blob]) => blob)))];
  const raw = run(["cat-file", "--batch"], `${blobs.join("\n")}\n`);
  const bodies = new Map();
  for (let at = 0; at < raw.length;) {
    const end = raw.indexOf(10, at);
    const [blob, , size] = raw.subarray(at, end).toString("latin1").split(" ");
    bodies.set(blob, raw.subarray(end + 1, end + 1 + Number(size)));
    at = end + 2 + Number(size);
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-prints-"));
  try {
    versions.forEach(([id, files], n) => {
      const dir = path.join(temp, String(n), id.split("/").at(-1));
      for (const [name, blob] of files) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), bodies.get(blob));
      }
      add(record, id, printOf(id.split("/")[0], dir));
      fs.rmSync(path.join(temp, String(n)), { recursive: true, force: true });
    });
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return render(record);
}

module.exports = { FILE, withItemsOfToday, withHistory };

if (require.main === module) {
  const args = process.argv.slice(2);
  const file = path.join(ROOT, FILE);
  const now = fs.readFileSync(file, "utf8");
  const at = args.indexOf("--history");
  const { trackedFiles } = require("./arrange-project.cjs");
  let want = now;
  if (at >= 0) want = withHistory(want, args.slice(at + 1));
  if (at >= 0 || args.includes("--write"))
    want = withItemsOfToday(want, { files: trackedFiles() || [] });
  if (want !== now) fs.writeFileSync(file, want);
  console.log(want === now ? "every item is known" : `written: ${FILE}`);
}
