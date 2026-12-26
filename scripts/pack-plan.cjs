#!/usr/bin/env node
/**
 * FRIDAY · what goes into the EXE, and where it is unpacked.
 *
 * electron-builder.yml says which folders are packed (its lists are written from PATHS, electron/friday-contract.cjs). The
 * build folder may also be the owner's FRIDAY folder, so a file of his can lie between FRIDAY's own. This plan holds the
 * packed folders against the list of files FRIDAY brings (the Git index, or in a folder without .git what the last update
 * laid down) and leaves every other file out, by name:
 *
 *   planOf({ root })   { how, sets, left, old, edited }: what is packed, what is left out (`old`: the part of it an older
 *                      FRIDAY brought and this one does not), which shipped file he changed
 *   configOf(plan)     the electron-builder configuration with one exclusion for each of them (scripts/electron-pack.cjs)
 *   packTable()        one line for each place in the installed program: { to, from, about }
 *
 *   node scripts/pack-plan.cjs           what this folder would pack, and what it leaves out
 *   node scripts/pack-plan.cjs --table   the table, as Markdown (docs/FRIDAY_BUILD_AND_RELEASE.md)
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const contract = require("../electron/friday-contract.cjs");
const { isIgnored } = require("../electron/builtins-sync.cjs");

const ROOT = path.resolve(__dirname, "..");
const CONFIG = "electron-builder.yml";
const TABLE_START = "<!-- pack-table:start -->";
const TABLE_END = "<!-- pack-table:end -->";

/** What the build itself makes in a packed place, so no list of source files names it. */
const BUILD_OUTPUT = [
  /^dist-desktop\//,
  /^resources\/(?:build-channel|build-info|builtins)\.json$/,
  // The packs and the offline Python wheels (stage-toolchain.cjs); toolchain-packs.json beside them holds their hashes.
  /^resources\/(?:toolchain|speech)\//,
  // The wake word trained on real speech (train-friday-wake.py): the model, its record and the part it listens with.
  /^resources\/wake\/(?:friday-wake\.json|friday\.onnx|wake-embed\.onnx)$/,
];
/** Written again while electron-builder runs, and checked by their own record: not in the hashes of builtins.json. */
const OWN_RECORD =
  /^resources\/(?:toolchain|speech)\/|^resources\/(?:build-channel|build-info|builtins)\.json$/;
/** Setup and the build write it on this PC (the newest Python packages), so a change of it is no edit of his. */
const BY_THE_MACHINE = "config/wheelhouse.lock.json";
/** Caches, droppings of Windows and what electron-builder never copies: left out without a word. */
const isSilent = (rel) => rel.split("/").some(isIgnored);

const slashed = (name) => name.split(path.sep).join("/");
const under = (folder, name) => (folder ? `${folder}/${name}` : name);

const readConfig = (root = ROOT) =>
  require("js-yaml").load(fs.readFileSync(path.join(root, CONFIG), "utf8"));

const git = (root, args) =>
  spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
const lines = (run) =>
  run && !run.error && run.status === 0 ? String(run.stdout).split("\0").filter(Boolean) : null;

/**
 * The files FRIDAY brings: { how: "git" | "update" | "none", has(rel), changed(rel) }. Names are compared without case, as
 * Windows does. "none" (an unzipped folder that was never updated, a Git folder without a working Git, a record of another
 * version than the one that lies here): nobody can say, so only PATHS decides. A list that is too old would leave the new
 * files of FRIDAY out of the EXE.
 */
function sourceList(root = ROOT, { run = git } = {}) {
  const fold = (name) => String(name).toLowerCase();
  const nobodyKnows = { how: "none", has: () => true, changed: () => false };
  if (fs.existsSync(path.join(root, ".git"))) {
    const files = lines(run(root, ["ls-files", "-z"]));
    if (files?.length) {
      const known = new Set(files.map(fold));
      const edited = new Set(
        (lines(run(root, ["diff", "--name-only", "-z", "HEAD"])) || []).map(fold),
      );
      return {
        how: "git",
        has: (rel) => known.has(fold(rel)),
        changed: (rel) => edited.has(fold(rel)),
      };
    }
    const at = path.join(root, ".git");
    if (fs.statSync(at).isFile() || fs.existsSync(path.join(at, "HEAD"))) return nobodyKnows;
  }
  try {
    const read = (name) => JSON.parse(fs.readFileSync(path.join(root, "system", name), "utf8"));
    const record = read("update-archive.json");
    const isCommit = (id) => /^[0-9a-f]{40}$/i.test(String(id || ""));
    let now = "";
    try {
      now = read("update-record.json").sourceCommit;
    } catch {
      /* no shared record: the list alone counts */
    }
    if (isCommit(now) && isCommit(record.commit) && now !== record.commit) return nobodyKnows;
    const known = new Map(
      Object.entries(record.files || {}).map(([rel, hash]) => [fold(rel), hash]),
    );
    if (known.size)
      return {
        how: "update",
        has: (rel) => known.has(fold(rel)),
        changed: (rel) => {
          const hash = known.get(fold(rel));
          return Boolean(hash) && hash !== fileSha(path.join(root, rel));
        },
      };
  } catch {
    /* no list: this folder was unzipped and never updated */
  }
  return nobodyKnows;
}

/** SHA-256 of a file as its bytes are on the disk. */
const fileSha = (file) => require("./place-build.cjs").sha256OfFile(fs, file);

/** electron-builder's own matcher, so the plan and the pack never read a pattern in two ways. */
function matcherOf(from, filter) {
  const { FileMatcher } = require("app-builder-lib/out/fileMatcher");
  const matcher = new FileMatcher(from, from, (text) => text, filter || []);
  if (matcher.isEmpty() || matcher.containsOnlyIgnore()) matcher.prependPattern("**/*");
  return matcher.createFilter();
}

/** One name as a pattern: a sign that means something in a pattern stands for any one sign. */
const literal = (name) => name.replace(/[*?[\]{}()!+@|$,#\\]/g, "?");

/**
 * One packed folder: { files, left, skip }. `files` and `left` are names inside it; `skip` are the patterns that leave out
 * what is not hers, one for a whole folder when nothing in it is.
 */
function walkSet(root, from, filter, isForeign) {
  const base = path.join(root, from);
  const wanted = matcherOf(base, filter);
  const walk = (dir) => {
    const out = { files: [], left: [], skip: [] };
    for (const entry of fs.readdirSync(path.join(base, dir), { withFileTypes: true })) {
      const name = under(dir, entry.name);
      const full = path.join(base, name);
      if (!wanted(full, entry)) continue;
      if (entry.isDirectory()) {
        const inner = walk(name);
        out.files.push(...inner.files);
        if (inner.files.length || !inner.skip.length) {
          out.left.push(...inner.left);
          out.skip.push(...inner.skip);
        } else {
          if (inner.left.length) out.left.push(`${name}/`);
          out.skip.push(`!${literal(name)}`, `!${literal(name)}/**`);
        }
      } else if (isForeign(under(from, name))) {
        if (!isSilent(name)) out.left.push(name);
        out.skip.push(`!${literal(name)}`);
      } else out.files.push(name);
    }
    return out;
  };
  const found = walk("");
  found.files.sort();
  found.left.sort();
  if (found.skip.length) {
    const after = matcherOf(base, [...(filter || ["**/*"]), ...found.skip]);
    const lost = found.files.find(
      (name) => !after(path.join(base, name), fs.statSync(path.join(base, name))),
    );
    if (lost)
      throw new Error(
        `${under(from, lost)} would be left out of the EXE with a file of nearly the same name beside it: rename that file (${found.left.slice(0, 5).join(", ")})`,
      );
  }
  return found;
}

/** Of what is left out, the items and files an older FRIDAY brought, unchanged: they are not the owner's. */
function broughtOnce(root, left) {
  const { wasShipped } = require("../electron/legacy-items.cjs");
  const { readRetired, isRetired } = require("./retired-files.cjs");
  const retired = readRetired(root);
  const isOld = (name) => {
    const rel = name.replace(/\/$/, "");
    const full = path.join(root, rel);
    if (rel === name) return isRetired(retired, rel, full);
    if (wasShipped(rel, full)) return true;
    const inside = fs.readdirSync(full, { withFileTypes: true });
    return (
      inside.length > 0 &&
      inside.every((entry) => isOld(`${rel}/${entry.name}${entry.isDirectory() ? "/" : ""}`))
    );
  };
  return left.filter(isOld);
}

/** What this folder packs: see the head of the file. */
function planOf({ root = ROOT, config = readConfig(root), list = sourceList(root) } = {}) {
  const named = new Set(
    contract.PATHS.filter(
      (one) => /^(?:source|shipped)$/.test(one.kind) && !/[/*]$/.test(one.path),
    ).map((one) => one.path.toLowerCase()),
  );
  const isForeign = (rel) =>
    isSilent(rel) ||
    (!list.has(rel) &&
      !named.has(rel.toLowerCase()) &&
      !BUILD_OUTPUT.some((made) => made.test(rel)));
  const sets = [];
  const left = [];
  for (const [at, one] of config.extraResources.entries()) {
    const from = slashed(path.normalize(one.from));
    const full = path.join(root, from);
    if (!fs.existsSync(full)) continue;
    const to = one.to ? slashed(path.normalize(one.to)) : "";
    if (fs.statSync(full).isFile()) {
      sets.push({ at, from, to, single: true, files: [""], skip: [] });
      continue;
    }
    const found = walkSet(root, from, one.filter, isForeign);
    left.push(...found.left.map((name) => under(from, name)));
    sets.push({ at, from, to, files: found.files, skip: found.skip });
  }
  // The Windows program lies in app.asar; the other parts of `files` are named one by one or made by the build.
  const program = walkSet(root, "electron", null, isForeign);
  left.push(...program.left.map((name) => `electron/${name}`));
  const packed = sets.flatMap((set) =>
    set.files.map((name) => (name ? `${set.from}/${name}` : set.from)),
  );
  const out = [...new Set(left)].sort();
  return {
    root,
    config,
    how: list.how,
    sets,
    programSkip: program.skip.map((one) => `!electron/${one.slice(1)}`),
    left: out,
    old: broughtOnce(root, out),
    edited: [...packed, ...program.files.map((name) => `electron/${name}`)]
      .filter((name) => name !== BY_THE_MACHINE && list.changed(name))
      .sort(),
  };
}

/** The electron-builder configuration of a plan: the one of the file, with what is not hers left out by name. */
function configOf(plan) {
  const bySet = new Map(plan.sets.map((set) => [set.at, set]));
  return {
    ...plan.config,
    files: [...plan.config.files, ...plan.programSkip],
    extraResources: plan.config.extraResources.map((one, at) => {
      const skip = bySet.get(at)?.skip || [];
      return skip.length ? { ...one, filter: [...(one.filter || ["**/*"]), ...skip] } : one;
    }),
  };
}

/**
 * Size and SHA-256 of every file the plan puts beside app.asar, by its name inside <root>\App\resources, as the bytes are:
 * `{ "config/kernel.yaml": "5120 <sha256>" }`. The packs of the toolchain have their own record and are not in it.
 */
function filesOf(plan) {
  const out = {};
  for (const set of plan.sets)
    for (const name of set.files) {
      const from = name ? `${set.from}/${name}` : set.from;
      if (OWN_RECORD.test(from)) continue;
      const full = path.join(plan.root, from);
      out[name ? under(set.to, name) : set.to] = `${fs.statSync(full).size} ${fileSha(full)}`;
    }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The place in the source tree a file of <root>\App\resources came from, or "" when nothing packs that name. */
function sourceOf(name, config = readConfig()) {
  let best = "";
  let length = -1;
  for (const { from, to = "" } of config.extraResources) {
    if (to && name !== to && !name.startsWith(`${to}/`)) continue;
    if (to.length <= length) continue;
    length = to.length;
    best = from + (to ? name.slice(to.length) : `/${name}`);
  }
  return best;
}

/** Names electron-builder and NSIS put beside app.asar themselves. */
const BY_THE_PACKER = /^(?:app\.asar|app\.asar\.unpacked\/.*|elevate\.exe|app-update\.yml)$/;
/** Files of <root>\App\resources that are not FRIDAY's own by the one table: what must never be in an EXE. */
function strangers(names, config = readConfig()) {
  return names.filter((name) => {
    if (BY_THE_PACKER.test(name)) return false;
    const from = sourceOf(name, config);
    return (
      !from ||
      /\.bak$/i.test(from) ||
      !(contract.isHers(from) || BUILD_OUTPUT.some((made) => made.test(from)))
    );
  });
}

/* ------------------------------------------------------------ what is unpacked where */

const ABOUT = {
  "CHANGELOG.md": "what is new, for the phone page",
  "docs/FRIDAY_MCP.md": "the guide FRIDAY gives to a connected program",
  "public/character": "second copy of the picture of FRIDAY, to repair it",
  "testing/evals": "the questions of the self-test of the brain",
};

/** One line for each place in the installed program: { to, from, about }. `to` starts at the FRIDAY folder. */
function packTable(config = readConfig()) {
  const rows = [
    ["App/FRIDAY.exe", "built", "the program itself, with Electron beside it"],
    ["App/Uninstall FRIDAY.exe", "installer/build/", "written by Setup"],
    [
      "App/resources/app.asar",
      "dist-desktop/, electron/, package.json, scripts/release-engine.cjs",
      "the window and the Windows program",
    ],
    ["App/resources/app.asar.unpacked/", "electron/", "the four files other programs start"],
  ];
  const place = (to, name) => `App/resources/${under(to, name)}`;
  for (const { from, to = "", filter } of config.extraResources) {
    const whole = !filter || filter.includes("**/*") || !filter.some((one) => one.endsWith("/**"));
    if (whole) {
      const folder =
        fs.existsSync(path.join(ROOT, from)) && fs.statSync(path.join(ROOT, from)).isDirectory();
      const end = folder ? "/" : "";
      rows.push([
        place(to, "").replace(/\/?$/, end),
        `${from}${end}`,
        ABOUT[from] || contract.classOf(`${from}${end}`).about,
      ]);
      continue;
    }
    const yes = filter.filter((one) => !one.startsWith("!"));
    for (const one of yes.filter((name) => name.endsWith("/**"))) {
      const at = one.slice(0, -2);
      rows.push([place(to, at), `${from}/${at}`, contract.classOf(`${from}/${at}`).about]);
    }
    const files = yes.filter((name) => !name.endsWith("/**"));
    if (files.length)
      rows.push([
        place(to, files.length > 5 ? "*" : files.join(", ")),
        files.length > 5 ? `${from}/*` : files.map((name) => `${from}/${name}`).join(", "),
        files.length > 5
          ? "defaults, catalogues and lists; only the files PATHS names one by one"
          : [...new Set(files.map((name) => contract.classOf(`${from}/${name}`).about))].join("; "),
      ]);
  }
  return rows.map(([to, from, about]) => ({ to, from, about }));
}

/** The table as Markdown, between its two marks, for the document that owns the build. */
function tableMarkdown() {
  const cell = (text) => text.replace(/\|/g, "\\|");
  return [
    TABLE_START,
    "",
    "| Unpacked to | Comes from | What it is |",
    "| --- | --- | --- |",
    ...packTable().map(
      (row) => `| \`${cell(row.to)}\` | \`${cell(row.from)}\` | ${cell(row.about)} |`,
    ),
    "",
    TABLE_END,
  ].join("\n");
}

module.exports = {
  ROOT,
  TABLE_START,
  TABLE_END,
  BUILD_OUTPUT,
  readConfig,
  sourceList,
  planOf,
  configOf,
  filesOf,
  fileSha,
  sourceOf,
  strangers,
  packTable,
  tableMarkdown,
};

if (require.main === module) {
  if (process.argv.includes("--table")) console.log(tableMarkdown());
  else {
    const plan = planOf();
    const count = plan.sets.reduce((sum, set) => sum + set.files.length, 0);
    console.log(`source list      : ${plan.how}`);
    console.log(`beside app.asar  : ${count} files`);
    console.log(`changed by you   : ${plan.edited.length}`);
    console.log(`left out         : ${plan.left.length}`);
    const old = new Set(plan.old);
    for (const name of plan.left)
      console.log(`  ${old.has(name) ? "of an older one" : "not packed     "} ${name}`);
  }
}
