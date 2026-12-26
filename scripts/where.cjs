#!/usr/bin/env node
/**
 * FRIDAY - where is it, whose is it, what holds it.
 *
 *   npm run where -- kernel/db.py          a path: its class, who uses it, its tests, documents and lock
 *   npm run where -- voice clone           words: the owner area, the feature rows, the shipped items, the headings,
 *                                          the files, and the code that says the words
 *
 * It reads the sources that already know this (PATHS, the route table, the feature catalogue, the registered
 * documents, the lock records) and Git's list of files. It keeps no list of its own and writes nothing.
 */
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const contract = require("../electron/friday-contract.cjs");
const { DOCUMENTS } = require("./docs-engine.cjs");

const ROOT = path.resolve(__dirname, "..");
const MAP = "ARCHITECTURE.md";
const FEATURES = "docs/FRIDAY_FEATURES.md";
const IS_TEST = /(^|\/)(__tests__|tests)\//;

const git = (root, args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\n")
      .filter(Boolean);
  } catch (error) {
    if (error.status === 1 && !String(error.stderr || "")) return []; // git grep: nothing found
    throw error;
  }
};
const read = (root, file) => {
  try {
    return fs.readFileSync(path.join(root, file), "utf8");
  } catch {
    return "";
  }
};
const cells = (line) =>
  line
    .replace(/^\||\|\s*$/g, "")
    .split("|")
    .map((cell) => cell.trim().replace(/\s+/g, " "));
/** The rows of a table in a document, one list of cells for each. */
const tableRows = (text) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|[\s:|-]+$/.test(line))
    .map(cells);
/** Folders of the code, without its tests. */
const CODE = "src electron kernel scripts installer updater builder".split(" ");
/** An item that ships: `tools/<category>/<id>/tool.json` and the like. Its files have the names of every other item. */
const ITEM =
  /^(tools|skills|agents|plugins|modules|workflows)\/(?:.*\/)?([^/]+)\/(tool|skill|plugin|workflow|module|manifest|index|main|SKILL)\.\w+$/;
const short = (text, most = 200) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/** Everything known about one path. */
function wherePath(rel, { root = ROOT, files = git(root, ["ls-files"]) } = {}) {
  const row = contract.classOf(rel);
  const kind = contract.KINDS[row.kind];
  // Only a file of the repository is looked for: by its name with the ending, or as an import writes it. A name every
  // folder has (index, main) says nothing, so it is asked for with its folder.
  const name = path.posix.basename(rel);
  const plain = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stem = name.replace(/\.[^.]+$/, "");
  const item = ITEM.exec(rel);
  const folder = /^(index|main|__init__|SKILL|manifest|item)$/.test(stem)
    ? `${plain(path.posix.basename(path.posix.dirname(rel)))}/`
    : "";
  const ways = [`(^|[^A-Za-z0-9_-])${folder}${plain(name)}`, `/${folder}${plain(stem)}["'\`]`];
  // So an item is asked for by its own name, which is its folder.
  if (item) ways.splice(0, 2, `(^|[^A-Za-z0-9_.-])${plain(item[2])}($|[^A-Za-z0-9_-])`);
  else if (!folder && name.endsWith(".py"))
    ways.push(`(from|import) ([a-z_.]+\\.)?${plain(stem)}( |$)`);
  const hits = !files.includes(rel)
    ? []
    : git(root, ["grep", "-lIE", ways.join("|")]).filter(
        (file) => file !== rel && !/^(CHANGELOG|releases\/)|\.gen\.ts$|package-lock/.test(file),
      );
  const locks = files.filter(
    (file) => /^config\/[a-z-]+-lock\.json$/.test(file) && read(root, file).includes(`"${rel}"`),
  );
  if (rel === "AGENTS.md") locks.push("config/agents-lock.json");
  return {
    path: rel,
    exists: fs.existsSync(path.join(root, rel)),
    whose: kind.label,
    kind: row.kind,
    place: row.path,
    about: row.about,
    usedFrom: row.by || "",
    update: kind.phases.update,
    locks: [...new Set(locks)],
    code: hits.filter((file) => !IS_TEST.test(file) && !/\.(md|json)$/.test(file)),
    tests: hits.filter((file) => IS_TEST.test(file)),
    documents: hits.filter((file) => file.endsWith(".md")),
  };
}

/** The places that speak of all the words, the best first. */
function whereWords(words, { root = ROOT, files = git(root, ["ls-files"]) } = {}) {
  // "clone", "cloning" and "clones" ask for one thing.
  const asked = words.map((word) => word.toLowerCase().replace(/(?<=.{4})(ing|ed|es|e|s)$/, ""));
  const all = (text) => asked.every((word) => text.toLowerCase().includes(word));
  const research = (row) => row.some((cell) => /^(ADOPT|ADAPT|REJECT)\b/.test(cell));
  // A hit in the name of a row says more than one somewhere in its text.
  const named = (list) => [
    ...list.filter((row) => all(row[0])),
    ...list.filter((row) => !all(row[0]) && all(row.join(" "))),
  ];
  const features = tableRows(read(root, FEATURES)).filter(
    (row) => row.length > 2 && !research(row),
  );
  const exact = named(features);
  // Nothing has all the words: the rows that have the most of them, never as if they had all.
  // A word counts from its first letter, a short one only whole: "pr" is not found in "approve" or "provider".
  const starts = asked.map(
    (word) =>
      new RegExp(
        `(^|[^a-z0-9])${word.replace(/\W/g, "\\$&")}${word.length < 4 ? "(?![a-z0-9])" : ""}`,
        "i",
      ),
  );
  // A rare word says more than one that many rows have ("uninstall" more than "page"), the name more than the text.
  const nearest = (list, most) => {
    const hits = (text) => starts.map((word) => word.test(text));
    const rows = list.map((row) => ({ row, name: hits(row[0]), text: hits(row.join(" ")) }));
    const weight = starts.map((_, n) => 1 / Math.max(1, rows.filter((one) => one.text[n]).length));
    const sum = (found) => found.reduce((total, hit, n) => total + (hit ? weight[n] : 0), 0);
    return rows
      .filter((one) => one.name.includes(true) || one.text.filter(Boolean).length > 1)
      .map((one) => ({ row: one.row, score: 2 * sum(one.name) + sum(one.text) }))
      .sort((one, two) => two.score - one.score)
      .slice(0, most)
      .map(({ row }) => row);
  };
  const near = exact.length ? [] : nearest(features, 5);
  // Only one table of the map names owner files.
  const table = read(root, MAP).split(/^## (?:\d+\. )?Which file owns what work$/m)[1] || "";
  const routeRows = tableRows(table.split(/^## /m)[0]).slice(1);
  const routes = named(routeRows);
  const nearRoutes = routes.length ? [] : nearest(routeRows, 3);
  // What a shipped item can do stands in its manifest: "compress" is an action, not a file.
  const items = files.filter((file) => ITEM.test(file) && /\.(json|md)$/.test(file));
  const actionHits = [];
  const spoken = [];
  for (const file of items) {
    const text = read(root, file);
    if (!all(`${file} ${text}`)) continue;
    // An instruction skill beside a manifest is the same item, said once.
    if (file.endsWith(".md")) {
      if (!items.includes(file.replace(/SKILL\.md$/, "skill.json"))) spoken.push(file);
      continue;
    }
    let actions;
    try {
      actions = Object.entries(JSON.parse(text).actions || {});
    } catch {
      continue; // a broken manifest does nothing
    }
    const hit = actions.filter((action) => all(`${file} ${JSON.stringify(action)}`));
    if (hit.length)
      actionHits.push(`${file}: ${hit.map(([id, action]) => action.id || id).join(", ")}`);
    else if (!actions.length) spoken.push(file);
  }
  const shipped = [...actionHits, ...spoken];
  // The words on one line of the code, the file that says them most often first.
  const code = asked.length
    ? git(root, [
        ...["grep", "-ciIF"],
        ...asked.flatMap((word, index) => [...(index ? ["--and"] : []), "-e", word]),
        "--",
        ...CODE.filter((folder) => fs.existsSync(path.join(root, folder))),
      ])
        .map((line) => /^(.*):(\d+)$/.exec(line))
        .filter((hit) => hit && !IS_TEST.test(hit[1]) && !/\.gen\.ts$|\.json$/.test(hit[1]))
        .sort((one, two) => two[2] - one[2])
        .map((hit) => `${hit[1]} (${hit[2]})`)
    : [];
  const headings = [];
  for (const { file } of DOCUMENTS)
    read(root, file)
      .split("\n")
      .forEach((line, index) => {
        if (/^#{1,4} /.test(line) && all(line)) headings.push(`${file}:${index + 1} ${line}`);
      });
  const paths = files.filter(all);
  return {
    routes: routes.map((row) => row.join(" -> ")),
    nearRoutes: nearRoutes.map((row) => row.join(" -> ")),
    features: exact.map((row) => row.join(" | ")),
    near: near.map((row) => row.join(" | ")),
    shipped,
    places: contract.PATHS.filter((row) => all(`${row.path} ${row.about}`)).map(
      (row) => `${row.path} (${contract.KINDS[row.kind].label}): ${row.about}`,
    ),
    headings,
    files: paths.filter((file) => !IS_TEST.test(file)),
    tests: paths.filter((file) => IS_TEST.test(file)),
    code,
  };
}

/** A feature in three short lines: its name, the files the row names, its tests. */
const feature = (row) => {
  const [name, ...rest] = row.split(" | ");
  const named = [
    ...new Set(rest.join(" ").match(/`[^`\s]+\.(cjs|mjs|tsx?|py|json|ps1|nsh|md)`/g) || []),
  ];
  const list = named.map((file) => file.slice(1, -1));
  const tests = list.filter((file) => /\.test\.tsx?$|(^|\/)test_/.test(file));
  const owners = list.filter((file) => !tests.includes(file));
  return [
    short(name),
    ...(owners.length ? [`    file: ${short(owners.join(", "), 400)}`] : []),
    ...(tests.length ? [`    test: ${short(tests.join(", "), 400)}`] : []),
  ].join("\n");
};

const block = (title, list, most = 12) =>
  list.length
    ? [
        "",
        `${title}:`,
        ...list.slice(0, most).map((line) => `  ${line}`),
        ...(list.length > most ? [`  and ${list.length - most} more`] : []),
      ]
    : [];

function describe(args, options = {}) {
  const root = options.root || ROOT;
  const rel = args.join(" ").replace(/\\/g, "/").replace(/^\.\//, "");
  if (args.length === 1 && (rel.includes("/") || fs.existsSync(path.join(root, rel)))) {
    const at = wherePath(rel, options);
    return [
      `${at.path}${at.exists ? "" : " (not in this folder)"}`,
      `  whose:   ${at.whose}${at.place && at.place !== at.path ? ` (${at.place})` : ""}: ${at.about}`,
      `  update:  ${at.update}`,
      ...(at.usedFrom ? [`  used by: ${at.usedFrom}`] : []),
      at.locks.length
        ? `  LOCKED:  ${at.locks.join(", ")}`
        : "  lock:    no hash lock lists it (the look, install, uninstall and setup are locked by the rulebook all the same)",
      ...block("Code that names it", at.code),
      ...block("Tests that name it", at.tests),
      ...block("Documents that name it", at.documents),
    ].join("\n");
  }
  const found = whereWords(args.flatMap((arg) => arg.split(/\s+/)).filter(Boolean), options);
  const lines = [
    ...block("Owner area (route table)", found.routes, 6),
    ...block("Nearest owner area (not all words)", found.nearRoutes),
    ...block("Files", found.files),
    ...block("Code that says it on one line (how often)", found.code, 8),
    ...block("Shipped items that do it", found.shipped, 6),
    ...block("Features, with file and test", found.features.map(feature), 6),
    ...block("Nearest features (not all words)", found.near.map(feature)),
    ...block("Folders and settings", found.places, 8),
    ...block("Documents", found.headings, 8),
    ...block("Tests", found.tests),
  ];
  if (!lines.length)
    return 'Nothing has all these words. Try one word, in English, or the text on the screen: git grep -n "<text>".';
  if (args.join(" ").trim().includes(" ")) lines.push("", "One word alone finds more.");
  return lines.join("\n").trim();
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.log("npm run where -- <path>   or   npm run where -- <words>");
    process.exitCode = 1;
  } else console.log(describe(args));
}

module.exports = { wherePath, whereWords, describe };
