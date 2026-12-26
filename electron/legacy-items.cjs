/**
 * FRIDAY · what an older FRIDAY left in the workspace (main process).
 *
 * Up to 1.3.5.7 a shipped skill was copied into the workspace as soon as it ran or was switched, a shipped plugin when it
 * was switched on, and a skill she wrote for the owner had no switch in the record. legacy-items.json holds the
 * fingerprint of every skill and plugin that release shipped, so its own copies (nobody's work) are told apart from what
 * the owner wrote or changed, also when the item itself does not ship any more.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/** `{ skills: { "<folder>": "<fingerprint>" }, plugins: {...}, off, onDemand }`; `off` shipped switched off, `onDemand` are the
 *  workflows that never started by themselves. */
/** Each print stands behind a "~", so that a secret scan does not take one beside a word like "keys" for a key. */
const SHIPPED = require("./legacy-items.json");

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
  own(SHIPPED[tree], name) && SHIPPED[tree][name] === `~${fingerprint(tree, pack)}`;

const isOnDemand = (id) => SHIPPED.onDemand.includes(id);
const shippedOff = (tree, name) => SHIPPED.off.includes(`${tree}/${name}`);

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

module.exports = { fingerprint, isShippedCopy, shippedOff, isOnDemand, isWrittenSkill };
