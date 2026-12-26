#!/usr/bin/env node
/**
 * FRIDAY - where is it, whose is it, what holds it.
 *
 *   npm run where -- kernel/db.py          a path: its class, who uses it, its tests, documents and lock
 *   npm run where -- voice clone           words: the owner area, the feature rows, the shipped items, the headings,
 *                                          the files, and the code that says the words
 *   npm run where -- voice clone --all     the same with every hit, no list cut short
 *
 * It reads the sources that already know this (PATHS, the tables of the map, the feature catalogue, the registered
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
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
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
/** The rows of the first table under one heading of the map, without its title row. */
const mapRows = (root, heading) => {
  const after = read(root, MAP).split(new RegExp(`^## (?:\\d+\\. )?${heading}$`, "m"))[1] || "";
  return tableRows(after.split(/^## /m)[0]).slice(1);
};
/**
 * Does the text have a word that begins with this one? A name in one piece counts by its parts ("box" in SearchBox), a
 * short word only whole: "pr" is not in "approve".
 */
const beginsIn = (word) => {
  const at = new RegExp(
    `(^|[^a-z0-9])${word.replace(/\W/g, "\\$&")}${word.length < 4 ? "s?(?![a-z0-9])" : ""}`,
    "i",
  );
  return (text) => at.test(text) || at.test(text.replace(/([a-z0-9])(?=[A-Z])/g, "$1 "));
};
/** Folders of the code, without its tests. */
const CODE = "src electron kernel scripts installer updater builder".split(" ");
/** An item that ships: `tools/<category>/<id>/tool.json` and the like. Its files have the names of every other item. */
const ITEM =
  /^(tools|skills|agents|plugins|modules|workflows)\/(?:.*\/)?([^/]+)\/(tool|skill|plugin|workflow|module|manifest|index|main|SKILL)\.\w+$/;
const short = (text, most = 200) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);

/** The files under a hash lock: file -> the lock records that list it. An entry may be one part, `package.json#scripts.x`. */
function hashLocks(root, files) {
  const locked = new Map();
  for (const lock of files.filter((file) => /^config\/[a-z-]+-lock\.json$/.test(file))) {
    let entries = {};
    try {
      entries = JSON.parse(read(root, lock)).files || {};
    } catch {
      /* a record that cannot be read locks nothing here; its own test fails */
    }
    for (const entry of Object.keys(entries)) {
      const [file, part] = entry.split("#");
      const name = part ? `${lock} (parts of it)` : lock;
      locked.set(file, [...new Set([...(locked.get(file) || []), name])]);
    }
  }
  return locked.set("AGENTS.md", ["config/agents-lock.json"]);
}

/** The areas of the map's table Locked and verified a path belongs to: by its row, or by the lock that row names. */
const lockedAreas = (root, rel, locks) =>
  mapRows(root, "Locked and verified")
    .filter((row) => row.length > 1)
    .filter(
      (row) =>
        [...row[1].matchAll(/`([^`]+)`/g)].some(([, place]) =>
          place.endsWith("/") ? `${rel}/`.startsWith(place) : place === rel,
        ) || locks.some((lock) => row.join(" ").includes(`\`${lock.split(" ")[0]}\``)),
    )
    .map((row) => row[0]);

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
  const hashed = hashLocks(root, files);
  const locks = hashed.get(rel) || [];
  const code = hits.filter((file) => !IS_TEST.test(file) && !/\.(md|json)$/.test(file));
  return {
    path: rel,
    exists: fs.existsSync(path.join(root, rel)),
    whose: kind.label,
    kind: row.kind,
    place: row.path,
    about: row.about,
    usedFrom: row.by || "",
    update: kind.phases.update,
    locks,
    areas: lockedAreas(root, rel, locks),
    lockedCallers: code.filter((file) => hashed.has(file) && /^(scripts|electron)\//.test(file)),
    code,
    tests: hits.filter((file) => IS_TEST.test(file)),
    documents: hits.filter((file) => file.endsWith(".md")),
  };
}

/** The places that speak of all the words, the best first. */
function whereWords(words, { root = ROOT, files = git(root, ["ls-files"]) } = {}) {
  // "clone", "cloning" and "clones" ask for one thing.
  const asked = words.map((word) => word.toLowerCase().replace(/(?<=.{4})(ing|ed|es|e|s)$/, ""));
  const starts = asked.map(beginsIn);
  const all = (text) => starts.every((begins) => begins(text));
  const research = (row) => row.some((cell) => /^(ADOPT|ADAPT|REJECT)\b/.test(cell));
  // A hit in the name of a row says more than one somewhere in its text.
  const named = (list, text = (row) => row.join(" ")) => [
    ...list.filter((row) => all(row[0])),
    ...list.filter((row) => !all(row[0]) && all(text(row))),
  ];
  const features = tableRows(read(root, FEATURES)).filter(
    (row) => row.length > 2 && !research(row),
  );
  // The names of its tests say what is held, not what the feature is.
  const exact = named(features, (row) => row.slice(0, -1).join(" "));
  // Nothing has all the words: the rows that have the most of them, never as if they had all.
  // A rare word says more than one that many rows have ("uninstall" more than "page"), the name more than the text.
  const nearest = (list, most) => {
    const hits = (text) => starts.map((begins) => begins(text));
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
  const routeRows = mapRows(root, "Which file owns what work");
  const routes = named(routeRows);
  const nearRoutes = routes.length ? [] : nearest(routeRows, 3);
  const subjects = mapRows(root, "Which document owns what").filter((row) => all(row[0]));
  // What a shipped item can do stands in its manifest: "compress" is an action, not a file.
  const items = files.filter((file) => ITEM.test(file) && /\.(json|md)$/.test(file));
  const whole = [];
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
    let manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      continue; // a broken manifest does nothing
    }
    // What the item calls itself says more than one of its sentences.
    if (all([ITEM.exec(file)[2], manifest.name, manifest.summary].join(" "))) {
      whole.push(`${file}: ${manifest.summary || manifest.name || "the whole item"}`);
      continue;
    }
    const actions = Object.entries(manifest.actions || {});
    const hit = actions.filter((action) => all(`${file} ${JSON.stringify(action)}`));
    if (hit.length)
      actionHits.push(`${file}: ${hit.map(([id, action]) => action.id || id).join(", ")}`);
    else if (!actions.length) spoken.push(file);
  }
  const shipped = [...whole, ...actionHits, ...spoken];
  // The words on one line of the code, the file that says them most often first.
  const folders = CODE.filter((folder) => fs.existsSync(path.join(root, folder)));
  const lines = new Map();
  if (asked.length && folders.length)
    for (const line of git(root, [
      ...["grep", "-iIF"],
      ...asked.flatMap((word, index) => [...(index ? ["--and"] : []), "-e", word]),
      ...["--", ...folders],
    ])) {
      const cut = line.indexOf(":");
      const file = line.slice(0, cut);
      if (IS_TEST.test(file) || /\.gen\.ts$|\.json$/.test(file) || !all(line.slice(cut + 1)))
        continue;
      lines.set(file, (lines.get(file) || 0) + 1);
    }
  const code = [...lines]
    .sort((one, two) => two[1] - one[1])
    .map(([file, count]) => `${file} (${count})`);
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
    subjects: subjects.map((row) => row.join(" -> ")),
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

/** Prints blocks; one that is cut says with which command the whole of it is seen. */
const printer =
  ({ all, command }) =>
  (title, list, most = 12) => {
    const cut = !all && list.length > most;
    return list.length
      ? [
          "",
          `${title}:`,
          ...(cut ? list.slice(0, most) : list).map((line) => `  ${line}`),
          ...(cut ? [`  and ${list.length - most} more: ${command} --all`] : []),
        ]
      : [];
  };

function describe(input, options = {}) {
  const root = options.root || ROOT;
  const args = input.filter((arg) => arg !== "--all");
  const block = printer({
    all: args.length < input.length,
    command: `npm run where -- ${args.join(" ")}`,
  });
  const rel = args.join(" ").replace(/\\/g, "/").replace(/^\.\//, "");
  if (args.length === 1 && (rel.includes("/") || fs.existsSync(path.join(root, rel)))) {
    const at = wherePath(rel, options);
    const locked = [
      ...(at.areas.length ? [`${at.areas.join("; ")} (${MAP}, Locked and verified)`] : []),
      ...(at.locks.length ? [`hash in ${at.locks.join(", ")}`] : []),
    ];
    const callers = at.lockedCallers.slice(0, 3).join(", ");
    return [
      `${at.path}${at.exists ? "" : " (not in this folder)"}`,
      `  whose:   ${at.whose}${at.place && at.place !== at.path ? ` (${at.place})` : ""}: ${at.about}`,
      `  update:  ${at.update}`,
      ...(at.usedFrom ? [`  used by: ${at.usedFrom}`] : []),
      ...(locked.length
        ? [`  LOCKED:  ${locked.join("; ")}`]
        : [
            `  lock:    no hash lock and no row of ${MAP}, Locked and verified, names it; a locked area is locked as a whole all the same`,
            ...(callers
              ? [
                  `  helper:  hash-locked files name it (${callers}); where one loads it, it belongs to that area too`,
                ]
              : []),
          ]),
      ...block("Code that names it", at.code),
      ...block("Tests that name it", at.tests),
      ...block("Documents that name it", at.documents),
    ].join("\n");
  }
  const found = whereWords(args.flatMap((arg) => arg.split(/\s+/)).filter(Boolean), options);
  const lines = [
    ...block("Owner area (route table)", found.routes, 6),
    ...block("Nearest owner area (not all words)", found.nearRoutes),
    ...block("Owner document", found.subjects),
    ...block("Files", found.files),
    ...block("Shipped items that do it", found.shipped, 6),
    ...block("Features, with file and test", found.features.map(feature), 6),
    ...block("Nearest features (not all words)", found.near.map(feature)),
    ...block("Folders and settings", found.places, 8),
    ...block("Documents", found.headings, 8),
    ...block("Code that says it on one line (how often)", found.code, 8),
    ...block("Tests", found.tests),
  ];
  if (!lines.length)
    return 'Nothing has all these words. Try one word, in English, or the text on the screen: git grep -n "<text>".';
  if (!found.routes.length && !found.nearRoutes.length && !found.subjects.length)
    lines.unshift(
      `No owner area and no owner document fits these words. The hits below only say them; the table is ${MAP}, Which file owns what work.`,
    );
  if (args.join(" ").trim().includes(" ")) lines.push("", "One word alone finds more.");
  return lines.join("\n").trim();
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (!args.length) {
    console.log("npm run where -- <path>   or   npm run where -- <words>   (--all: every hit)");
    process.exitCode = 1;
  } else console.log(describe(args));
}

module.exports = { wherePath, whereWords, describe };
