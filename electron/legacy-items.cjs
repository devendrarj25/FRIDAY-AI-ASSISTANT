/**
 * FRIDAY · what an older FRIDAY left in the workspace (main process).
 *
 * Up to 1.3.5.7 a shipped skill was copied into the workspace as soon as it ran or was switched, a shipped plugin when it
 * was switched on, and a skill she wrote for the owner had no switch in the record. legacy-items.json holds the
 * fingerprints of every version of every item FRIDAY ever shipped, by the place it lay in, so her own copies (nobody's work)
 * are told apart from what the owner wrote or changed, also when the item itself does not ship any more. `npm run arrange`
 * adds those of the items of today (scripts/item-prints.cjs), so the next version knows them too.
 *
 * That release also shipped them in the owner's own folders (friday-contract.cjs FORMER_HOMES). An update never deletes
 * there, so in a FRIDAY folder that is the source folder too they stay behind on the disk: `isLeftBehind` knows them, and
 * whoever reads the owner's folders passes them by.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/**
 * `{ skills: { "<folder>": "~<print> ~<print>" }, plugins: {...}, workflows: {...}, modules: {...}, shipped, off, onDemand }`:
 * the first four are the folders of the owner it shipped in (FORMER_HOMES, modules/ai), one print for each version;
 * `shipped` is every other place, `{ "tools/developer": { "<folder>": "~<print> ..." } }`; `off` shipped switched off, and
 * `onDemand` are the workflows that never started by themselves. Each print stands behind a "~", so that a secret scan does
 * not take one beside a word like "keys" for a key.
 */
const SHIPPED = require("./legacy-items.json");
const { shippedIdOf, formerIdOf, isOwnerSegment, isHers } = require("./friday-contract.cjs");

const SHIPPED_AUTHOR = "friday-core";
/** Written by a run, a switch or an install, never by the author. */
const BOOKKEEPING = new Set([
  "enabled",
  "verification",
  "createdAt",
  "updatedAt",
  "installedAt",
  "runs",
  "failures",
]);
const NOT_CONTENT = /^(?:readme\.md|versions\/.*|config\.json|data\/.*)$/i;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);

/** A run rewrote the manifest of a skill with these fields only, so only these say whether it was changed. */
const skillFacts = (m) => [
  m.name || "",
  m.risk || "safe",
  Number(m.version || 1),
  m.author || SHIPPED_AUTHOR,
  Array.isArray(m.inputs) ? m.inputs : [],
  Array.isArray(m.capabilities) ? m.capabilities : [],
];
const pluginFacts = (m) =>
  Object.keys(m)
    .filter((key) => !BOOKKEEPING.has(key))
    .sort()
    .map((key) => [key, m[key]]);

/** One short fingerprint of what an item is: its code and what its manifest says, without the bookkeeping. */
function fingerprint(tree, pack) {
  const hash = crypto.createHash("sha256");
  hash.update(
    JSON.stringify(tree === "skills" ? skillFacts(pack.manifest) : pluginFacts(pack.manifest)),
  );
  const files = pack.files
    .filter((file) => !NOT_CONTENT.test(file.path))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const { path: name, data } of files)
    hash.update(`\0${name}\0${data.toString("latin1").replace(/\r\n/g, "\n")}`);
  return hash.digest("hex").slice(0, 16);
}

/** Is this folder one of her own copies of something that release shipped, with nothing of the owner's in it? */
const isShippedCopy = (tree, name, pack) =>
  own(SHIPPED[tree], name) &&
  SHIPPED[tree][name].split(" ").includes(`~${fingerprint(tree, pack)}`);

const isOnDemand = (id) => SHIPPED.onDemand.includes(id);
const shippedOff = (tree, name) => SHIPPED.off.includes(`${tree}/${name}`);

/** Did that release ship something under this folder name in one of the owner's folders ("plugins/installed/x")? */
const shippedBefore = (id) =>
  Boolean(shippedIdOf(id)) && own(SHIPPED[id.split("/")[0]], id.split("/").slice(2).join("/"));

const prints = new Map();
/** The fingerprint of an item folder as it is on disk, read again only when one of its files changed. "" when unreadable. */
function printOf(tree, dir) {
  try {
    const stamp = require("./builtins-sync.cjs").itemStamp(dir);
    const hit = prints.get(dir);
    if (hit && stamp && hit.stamp === stamp) return hit.print;
    const kinds = require("./capability-kinds.cjs");
    const { manifest, name, raw } = kinds.manifestIn(dir, tree);
    const read = manifest
      ? require("./tool-pack.cjs").readPackFiles(dir, { tree, manifest: name })
      : { ok: false };
    // A SKILL.md is its instructions too (tool-lifecycle.cjs loadPack reads it the same way).
    const files = kinds.isSkillText(name)
      ? [{ path: name, data: Buffer.from(raw, "utf8") }, ...(read.files || [])]
      : read.files;
    const print = read.ok ? fingerprint(tree, { manifest, files }) : "";
    if (prints.size > 4000) prints.clear();
    prints.set(dir, { stamp, print });
    return print;
  } catch {
    return "";
  }
}

/** Its modules in this folder of the owner's have no new home: the modules of today do their work (`aliases`). */
const GONE_HOME = "modules/ai/";

/** The prints of every version FRIDAY shipped under exactly this id ("tools/developer/x", "plugins/installed/x"). */
function printsAt(id) {
  const [tree, segment, ...rest] = String(id || "").split("/");
  const name = rest.join("/");
  const former = shippedIdOf(id) || String(id).startsWith(GONE_HOME);
  const list = former ? SHIPPED[tree] : SHIPPED.shipped[`${tree}/${segment}`];
  return own(list, name) ? list[name].split(" ") : [];
}

/**
 * Is the folder `dir` of this id an untouched copy of something FRIDAY shipped there, in any version up to this one? Then it
 * is hers, also when it does not ship any more or ships in another version. `false` = he made or changed it, or it is newer.
 */
function wasShipped(id, dir) {
  const known = printsAt(id);
  return known.length > 0 && known.includes(`~${printOf(String(id).split("/")[0], dir)}`);
}

/** Does the id name a place that is the owner's today and that release shipped something in? */
const inFormerHome = (id) =>
  Boolean(shippedIdOf(id)) ||
  String(id || "").startsWith(GONE_HOME) ||
  (!isHers(`${id}/x`) && printsAt(id).length > 0);

/**
 * Is this id in a folder of the owner's an item of his own, never one of that release? A build of the source folder he works
 * in packed his items as well, so its record of what shipped names them too.
 */
function isOnlyHis(id) {
  const [tree, segment, ...rest] = String(id || "").split("/");
  return isOwnerSegment(tree, segment) && !own(SHIPPED[tree], rest.join("/"));
}

/**
 * Is the folder `dir` of the id "plugins/installed/x" only a file set that an update left behind, with nothing of the
 * owner's in it: what FRIDAY shipped there in any version, or the very thing that ships today (`shippedDir`)?
 */
function isLeftBehind(id, dir, shippedDir = "") {
  if (!inFormerHome(id)) return false;
  if (wasShipped(id, dir)) return true;
  const print = shippedDir ? printOf(id.split("/")[0], dir) : "";
  return Boolean(print && print === printOf(id.split("/")[0], shippedDir));
}

/**
 * Does the owner have an item of his own under the id a shipped one had before, or would have had ("plugins/core/x" and his
 * "plugins/installed/x")? What an update left behind and his copy of the shipped one are not that.
 */
function isHisOwn(root, id, shippedDir = "") {
  const former = formerIdOf(id);
  if (!former || !root || shippedBefore(former)) return false;
  const dir = path.join(root, ...former.split("/"));
  return fs.existsSync(dir) && !isLeftBehind(former, dir, shippedDir);
}

/**
 * The key a record of the owner's (a grant, a time, a run) may still have for a shipped item that moved: its id of up to
 * 1.3.5.7, or "" when an item of his own has that id today, so that the two never read each other's. `id` may name an
 * action ("plugins/core/x#tool").
 */
function formerKey(root, id) {
  const former = formerIdOf(id);
  if (!former || !root) return former;
  const item = former.split("#")[0];
  const dir = path.join(root, ...item.split("/"));
  if (!fs.existsSync(dir) || isLeftBehind(item, dir)) return former;
  // A file he changed by hand stands beside the shipped one until it came through FRIDAY (capabilities.cjs mergeScans).
  const known = require("./capability-trust.cjs").trustOf(root, item);
  return shippedBefore(item) && !known ? former : "";
}

/**
 * The other key a record may hold for this item: the one it had before (`formerKey`), or, for his copy of a shipped one in
 * his own folder, the one of the item it stands for. "" when there is none.
 */
function otherKey(root, id) {
  const former = formerKey(root, id);
  const ships = former || !root ? "" : shippedIdOf(id);
  if (!ships) return former;
  const { forks } = require("./capabilities.cjs").readStateFile(root).value;
  return own(forks, id.split("#")[0]) ? ships : "";
}

/**
 * A skill she wrote (or changed) for the owner through her own writer: it counted its runs, and its author or its kept
 * versions say it is not a copy of what ships. A folder put there by hand has none of that and stays untested.
 */
function isWrittenSkill(name, dir, manifest) {
  if (!manifest || !fs.existsSync(path.join(dir, "skill.mjs"))) return false;
  if (![manifest.version, manifest.createdAt, manifest.runs].every(Number.isFinite)) return false;
  return (
    (manifest.author || SHIPPED_AUTHOR) !== SHIPPED_AUTHOR ||
    fs.existsSync(path.join(dir, "versions")) ||
    !own(SHIPPED.skills, name)
  );
}

module.exports = {
  fingerprint,
  isShippedCopy,
  printOf,
  wasShipped,
  inFormerHome,
  isLeftBehind,
  formerKey,
  otherKey,
  isOnlyHis,
  isHisOwn,
  shippedBefore,
  shippedOff,
  isOnDemand,
  isWrittenSkill,
};
