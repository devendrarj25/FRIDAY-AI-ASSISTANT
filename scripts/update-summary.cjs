"use strict";
/**
 * FRIDAY - what an update changed and what of the owner's stayed, in plain words: the rows at the end of
 * `npm run update:root` on both routes, and system/update-summary.json, which FRIDAY reads when he asks what the last
 * update brought. It only compares texts the update already holds; it changes nothing and never stops an update.
 */
const path = require("node:path");

const FILE = "system/update-summary.json";
const MAX_NAMES = 200;

const TREE_WORDS = {
  agents: "agent",
  skills: "skill",
  tools: "tool",
  modules: "module",
  plugins: "plugin",
  workflows: "workflow",
};
/** Shipped files in config/ that serve the repository, no default he would notice. */
const RECORDS =
  /^config\/(?:[^/]*[-.]lock\.json|friday-version\.json|project-structure\.json|test-literals-allow\.json|advisory-allow\.json|brain-wiring-ledger\.json|cognitive-baseline\.json|production-capability-map\.json|voice-hardware-validation\.json|version-caps\.json)$/;

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
};
/** [{ name, from, to }] of two { name: version } maps; "" = not there. */
function differences(before, after) {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return names
    .filter((name) => before[name] !== after[name])
    .map((name) => ({ name, from: before[name] || "", to: after[name] || "" }));
}
const npmPackages = (text) => {
  const pkg = parse(text);
  return { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies };
};
const pythonPackages = (text) => {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const hit = /^([A-Za-z0-9][\w.-]*(?:\[[\w,.-]+\])?)\s*([^#;]*)/.exec(line);
    if (hit) out[hit[1]] = hit[2].trim() || "any version";
  }
  return out;
};
/** What a new version does once to the stored data: the numbered steps, and the columns the database gets. */
const dataSteps = (text) =>
  Object.fromEntries(
    [...String(text || "").matchAll(/\bid:\s*"(\d{4}-[\w-]+)"/g)].map((hit) => [hit[1], "step"]),
  );
const columns = (text) => {
  const block = /ADDED_COLUMNS\b[^(]*\(([\s\S]*?)\n\)/.exec(String(text || ""));
  return Object.fromEntries(
    [...(block ? block[1] : "").matchAll(/\(\s*"(\w+)",\s*"(\w+)"/g)].map((hit) => [
      `${hit[1]}.${hit[2]}`,
      "column",
    ]),
  );
};

/** The capability item a file belongs to ("tools/text/case/index.cjs" -> "tools/text/case"), "" for any other file. */
const itemOf = (rel) => {
  const parts = rel.split("/");
  return parts.length > 3 && TREE_WORDS[parts[0]] ? parts.slice(0, 3).join("/") : "";
};
/** An item came or went when its manifest did. */
const itemsOf = (names) =>
  [
    ...new Set(
      names
        .filter((rel) =>
          /\/(?:manifest|agent|skill|tool|module|plugin|workflow)\.json$|\/SKILL\.md$/i.test(rel),
        )
        .map(itemOf)
        .filter((id) => id && id.split("/").length === 3),
    ),
  ].sort();

/**
 * @param {object} input
 *   added, changed, removed  the source files the update wrote, replaced and took away
 *   readOld(rel), readNew(rel)  their text before and after ("" when there is none)
 *   edited   files of FRIDAY's he had changed: { kept: [], replaced: [] }
 *   his      files of his that had the name of a new one: []
 *   from, to, version, at, route
 */
function describe(input) {
  const { classOf } = require("./update-root.cjs").electronModule("friday-contract.cjs");
  const { added = [], changed = [], removed = [], readOld, readNew } = input;
  const touched = new Set([...added, ...changed]);
  const pair = (rel, read) =>
    touched.has(rel) ? differences(read(readOld(rel)), read(readNew(rel))) : [];
  const newItems = itemsOf(added);
  const isNew = new Set(newItems);
  const goneItems = itemsOf(removed).filter((id) => !isNew.has(id));
  const changedItems = [...new Set([...touched].map(itemOf).filter(Boolean))].filter(
    (id) => !isNew.has(id) && id.split("/").length === 3,
  );
  const requirements = [...touched].filter((rel) => /^kernel\/requirements[^/]*\.txt$/.test(rel));
  return {
    at: input.at,
    route: input.route,
    from: input.from || "",
    to: input.to || "",
    version: input.version || { from: "", to: "" },
    files: { added: added.length, changed: changed.length, removed: removed.length },
    items: {
      added: newItems.slice(0, MAX_NAMES),
      changed: changedItems.sort().slice(0, MAX_NAMES),
      removed: goneItems.slice(0, MAX_NAMES),
    },
    defaults: [...touched]
      .filter(
        (rel) => /^config\//.test(rel) && !RECORDS.test(rel) && classOf(rel).kind === "shipped",
      )
      .sort()
      .map((rel) => ({ file: rel, about: classOf(rel).about })),
    npm: pair("package.json", npmPackages),
    // Two lists may name one package: it is said once.
    python: Object.values(
      Object.fromEntries(
        requirements
          .flatMap((rel) => pair(rel, pythonPackages))
          .map((one) => [`${one.name} ${one.from} ${one.to}`, one]),
      ),
    ),
    dataSteps: [
      ...pair("electron/data-migrations.cjs", dataSteps),
      ...pair("kernel/db.py", columns),
    ]
      .filter((one) => one.to)
      .map((one) => ({ id: one.name, kind: one.to })),
    stayed: {
      edits: (input.edited?.kept || []).slice(0, MAX_NAMES),
      replacedEdits: (input.edited?.replaced || []).slice(0, MAX_NAMES),
      sameName: (input.his || []).slice(0, MAX_NAMES),
      dataFiles: input.dataFiles || 0,
    },
  };
}

const some = (names, limit = 4) =>
  `${names.slice(0, limit).join(", ")}${names.length > limit ? ` and ${names.length - limit} more` : ""}`;
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** "3 skills (a, b, c), 1 plugin (d)" */
const itemWords = (ids) =>
  Object.entries(TREE_WORDS)
    .map(([tree, word]) => [word, ids.filter((id) => id.startsWith(`${tree}/`))])
    .filter(([, mine]) => mine.length)
    .map(
      ([word, mine]) =>
        `${count(mine.length, word)} (${some(
          mine.map((id) => id.split("/")[2]),
          3,
        )})`,
    )
    .join(", ");
/** What came or changed first, what went last. */
const packageWords = (list) =>
  some(
    [...list]
      .sort((a, b) => Number(!a.to) - Number(!b.to))
      .map((one) =>
        !one.from
          ? `${one.name} (new)`
          : !one.to
            ? `${one.name} (not needed any more)`
            : `${one.name} ${one.from} -> ${one.to}`,
      ),
  );

/** The rows of the closing table. What did not change has no row. */
function rowsOf(summary, { builds = false } = {}) {
  const rows = [];
  const say = (what, detail) => detail && rows.push({ state: "DONE", what, detail });
  const { items, files, defaults, npm, python, dataSteps: steps, stayed, version } = summary;
  if (version.from && version.to && version.from !== version.to)
    say("version", `FRIDAY ${version.from} -> ${version.to}`);
  say("new in FRIDAY", itemWords(items.added));
  say("improved", itemWords(items.changed));
  say("not shipped now", itemWords(items.removed));
  if (files.added + files.changed + files.removed)
    say(
      "all files",
      `${files.added} new, ${files.changed} replaced by the new version, ${files.removed} not needed any more`,
    );
  if (defaults.length)
    say(
      "defaults",
      `${some(defaults.map((one) => `${one.about} (${path.posix.basename(one.file)})`))}; your own choices in config stay`,
    );
  if (npm.length) say("program packages", packageWords(npm));
  if (python.length)
    say(
      "python changes",
      `${packageWords(python)}; ${builds ? "the build that follows installs them" : "the next build installs them"}`,
    );
  if (steps.length)
    say(
      "your data later",
      `${some(steps.map((one) => one.id))}: done once at the first start of the new version, after a copy; nothing of yours is removed`,
    );
  const kept = [
    stayed.dataFiles
      ? `${count(stayed.dataFiles, "file")} of yours (settings, chats, memory, items, downloads, models)`
      : "",
    stayed.edits.length
      ? `${count(stayed.edits.length, "edit")} of yours in FRIDAY's own files`
      : "",
  ].filter(Boolean);
  if (kept.length) rows.push({ state: "KEPT", what: "stayed as it was", detail: kept.join(", ") });
  return rows;
}

/** Writes the summary for FRIDAY; a summary that cannot be written is no fault of the update. */
function save(root, summary) {
  try {
    require("./atomic-json.cjs").atomicWriteJson(path.join(root, ...FILE.split("/")), summary);
    return true;
  } catch {
    return false;
  }
}

/** After an Undo the summary says so, and FRIDAY does not tell him of things that are gone again. */
function markUndone(root) {
  const summary = require("./atomic-json.cjs").readJsonSafe(
    path.join(root, ...FILE.split("/")),
    null,
  );
  if (summary) save(root, { ...summary, undone: true });
}

module.exports = { FILE, describe, rowsOf, save, markUndone };
