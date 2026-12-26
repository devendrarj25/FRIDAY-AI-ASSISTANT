#!/usr/bin/env node
/**
 * FRIDAY · project arranger: the repository stays clean, arranged and free of doubles.
 *
 * What lies where is decided by PATHS in electron/friday-contract.cjs; this script holds the repository to it:
 *
 *   node scripts/arrange-project.cjs            the check (npm run arrange:check): exit 1 when something is wrong
 *   node scripts/arrange-project.cjs --build    the same before a build in the owner's folder: only what would break the
 *                                               build stops it, the rest is a notice
 *   node scripts/arrange-project.cjs --fix      writes the generated parts (npm run arrange): config/project-structure.json
 *                                               and the marked blocks of .gitignore and electron-builder.yml,
 *                                               and the fingerprints of today's items (scripts/item-prints.cjs)
 *   node scripts/arrange-project.cjs --clean    --fix, and empties the scratch folders
 *
 * It judges tracked files only: those of the Git index, or in a folder without .git those the last update laid down
 * (system/update-archive.json). In the owner's FRIDAY folder everything else is his, so it is never a fault, never moved and
 * never deleted. One thing beside them is told: a file in config/ or resources/ that code of FRIDAY's names and Git ignores
 * because it has no row (`unlisted`).
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const contract = require(path.join(root, "electron", "friday-contract.cjs"));

const posix = (p) => p.split(path.sep).join("/");
const text = (file) => {
  try {
    return fs.readFileSync(path.join(root, file), "utf8").replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
};

/* ------------------------------------------------------------ the generated parts */

/** The canonical layout, straight from the contract. */
const loadManifest = () => contract.SOURCE_LAYOUT;

const MARK = (word) =>
  `# ${word} generated from PATHS (electron/friday-contract.cjs): npm run arrange`;
/** The top folders with a place that goes into the EXE: each has a block in electron-builder.yml. */
const packedFolders = () => [
  ...new Set(
    contract.PATHS.filter((one) => one.path.includes("/") && (one.kind === "shipped" || one.pack))
      .map((one) => one.path.split("/")[0])
      .sort(),
  ),
];

/** `text` with what stands between the two marks replaced; null when a mark is missing. */
function withBlock(source, indent, lines, name = "") {
  const start = `${indent}${MARK(`>>>${name}`)}\n`;
  const end = `${indent}${MARK(`<<<${name}`)}\n`;
  const from = source.indexOf(start);
  const to = source.indexOf(end);
  if (from < 0 || to < from) return null;
  const body = lines.map((line) => `${indent}${line}\n`).join("");
  return source.slice(0, from + start.length) + body + source.slice(to);
}

/**
 * The record of every item FRIDAY ever shipped, with those of today: what lets the next version know its own old copy. Only
 * a clone writes it: in the owner's folder an item he changed is his, never one more version of hers.
 */
function itemPrints() {
  const file = "electron/legacy-items.json";
  const now = text(file) ?? "";
  const files = now && fs.existsSync(path.join(root, ".git")) ? trackedFiles() : null;
  if (!files) return { file, now, want: now };
  return { file, now, want: require("./item-prints.cjs").withItemsOfToday(now, { root, files }) };
}

/** Every generated part: { file, now, want, lost? }. `want` null = its marks are gone (`lost`: of which folder). */
function generated() {
  const mirror = {
    $generated:
      "GENERATED FILE — do not edit. Source of truth: electron/friday-contract.cjs (PATHS and SOURCE_LAYOUT). Regenerate with `node scripts/arrange-project.cjs --fix`.",
    ...loadManifest(),
  };
  const ignore = text(".gitignore") ?? "";
  const builder = text("electron-builder.yml") ?? "";
  let packed = builder;
  const lost = [];
  for (const folder of packedFolders()) {
    const next = withBlock(
      packed,
      "      ",
      contract.packList(folder).map((line) => `- ${JSON.stringify(line)}`),
      ` ${folder}`,
    );
    if (next === null) lost.push(folder);
    else packed = next;
  }
  return [
    {
      file: "config/project-structure.json",
      now: text("config/project-structure.json"),
      want: `${JSON.stringify(mirror, null, 2)}\n`,
    },
    { file: ".gitignore", now: ignore, want: withBlock(ignore, "", contract.ignoreList()) },
    { file: "electron-builder.yml", now: builder, want: lost.length ? null : packed, lost },
    itemPrints(),
  ];
}

/** Writes one generated part when it differs. Line ends are not content: a Windows checkout may hold CRLF. */
function writePart({ file, now, want }) {
  if (want === null || now === want) return false;
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), want);
  return true;
}
/** Rewrites config/project-structure.json when it differs from the contract. */
const writeManifestMirror = () => writePart(generated()[0]);

/** Every folder the manifest declares, in tree order. */
function declaredFolders(manifest) {
  return Object.values(manifest.trees).flatMap((tree) => tree.folders);
}

/* ------------------------------------------------------------ the tracked files */

/** The files the repository brings, root-relative with "/", or null when nothing says which they are. */
function trackedFiles() {
  const there = (files) => files.filter((file) => file && fs.existsSync(path.join(root, file)));
  if (fs.existsSync(path.join(root, ".git"))) {
    const run = spawnSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
    if (!run.error && run.status === 0) return there([...new Set(run.stdout.split("\0"))]);
  }
  try {
    const record = JSON.parse(
      fs.readFileSync(path.join(root, "system", "update-archive.json"), "utf8"),
    );
    const files = Object.keys(record.files || {});
    return files.length ? there(files) : null;
  } catch {
    return null;
  }
}

/** The one folder Git has to keep although nothing lies in it yet: the slot of a wake word trained on real speech. */
const PLACEHOLDERS = new Set(["resources/wake/.gitkeep"]);

/** Folder names: lower case with hyphens; the two others are fixed by the tools that read them. */
const FOLDER_NAME = /^\.?[a-z0-9]+(?:[._-][a-z0-9]+)*$|^__tests__$|^ISSUE_TEMPLATE$/;
/** A name an editor, a merge tool or a copy by hand leaves behind. */
const STRAY_NAME =
  /[^\x21-\x7e]|\(\d+\)|(?:^|\/)(?:Thumbs\.db|\.DS_Store|desktop\.ini|Untitled[^/]*|New folder[^/]*)$|(?:\.(?:orig|rej|bak|tmp|swp|old|log|pyc)|~)$|(?: - |[ _])copy\.[^/.]+$/i;

/** Same bytes on purpose, with the reason. A file inside a capability pack is not listed: a pack runs alone in its folder. */
const SAME_ON_PURPOSE = [
  {
    files: [
      "resources/samples/backup/documents/agreement.txt",
      "resources/samples/documents/agreement.txt",
    ],
    why: "the two sides of the backup example",
  },
  {
    files: ["resources/samples/download.bin", "resources/samples/logo.png"],
    why: "the example of a download without its right ending",
  },
];
const IN_PACK = /^(?:agents|modules|plugins|skills|tools|workflows)\/[^/]+\/[^/]+\/.+/;

/** Code no other code names although it is wanted, with the reason. The list may only get shorter. */
const USED_BY_HAND = {
  "scripts/build-friday-runtime-llm.cjs": "command: builds the owner's own llama.cpp",
  "scripts/build-friday-runtime.cjs": "command: builds the owner's own ONNX Runtime",
  "scripts/build-hinglish-lexicon.cjs": "command: proposes new words for the lexicon",
  "scripts/cloud-agent-install.sh": "command: prepares a cloud machine (AGENTS.md)",
  "scripts/cloud-agent-start.sh": "command: starts the services on a cloud machine (AGENTS.md)",
  "scripts/install-python-deps.cmd": "command: setup of Python alone (INSTALL.md)",
  "scripts/mcp-bundle.cjs": "command: packs the MCP connection for other programs",
  "scripts/workflow-resolve.cjs": "resolves every command of the workflows for their test",
  "kernel/uia_overlay.py": "tested, waits for the voice targets on the screen",
  "kernel/voice_derive.py": "command: makes a smaller copy of a voice model",
  "src/components/friday/VoiceTargetsOverlay.tsx":
    "tested, waits for the voice targets on the screen",
  "src/lib/friday/brain/observer-registry.ts": "the order of the observers, for its test",
  "src/lib/friday/self/eval-desktop-replay.ts": "measurement, run by its test",
  "src/lib/friday/self/eval-fixtures.ts": "measurement, run by its test",
  "src/lib/friday/voice-engine/transcript-llm-cleanup.ts": "tested, waits for its measurement",
};
/** Code read as a whole folder or found by its place, so no other file has to name it. */
const FOUND_BY_PLACE =
  /(?:^|\/)index\.[a-z]+$|\.d\.ts$|\.test\.|^core\/(?:__tests__|fixtures)\/|^kernel\/(?:tests\/|__init__)|^src\/routes\/|^scripts\/git-hooks\/|^electron\/collections-guide\/|^\.github\//;
const CODE = /\.(?:cjs|mjs|js|ts|tsx|py|ps1|cmd|bat|sh|nsh|css|html)$/;
const READABLE = /\.(?:cjs|mjs|js|ts|tsx|py|ps1|cmd|bat|sh|nsh|css|html|json|ya?ml|toml)$/;
/** Tests and the lists of names prove no use. */
const NO_USE =
  /^core\/(?:__tests__|fixtures)\/|^kernel\/tests\/|^config\/[a-z-]*lock[^/]*$|^config\/project-structure\.json$|^package-lock\.json$|^electron\/friday-contract\.cjs$|^scripts\/arrange-project\.cjs$/;

function doubles(files) {
  const bySize = new Map();
  for (const file of files) {
    if (IN_PACK.test(file)) continue;
    const { size } = fs.statSync(path.join(root, file));
    if (size) bySize.set(size, [...(bySize.get(size) || []), file]);
  }
  const allowed = new Set(SAME_ON_PURPOSE.map((one) => one.files.join("\n")));
  const out = [];
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const byHash = new Map();
    for (const file of group) {
      const hash = crypto
        .createHash("sha256")
        .update(fs.readFileSync(path.join(root, file)))
        .digest("hex");
      byHash.set(hash, [...(byHash.get(hash) || []), file]);
    }
    for (const same of byHash.values())
      if (same.length > 1 && !allowed.has([...same].sort().join("\n"))) out.push(same.sort());
  }
  return out;
}

/** A file name with a code ending, as another file writes it. */
const NAMED = /[\w-][\w.-]*\.(?:cjs|mjs|js|tsx?|py|ps1|cmd|bat|sh|nsh|css|html)\b/g;
/**
 * Code files no other file of the product calls: neither by their full name ("friday-paths.cjs") nor as the end of a path
 * ("./friday-paths", "@/lib/friday/persist"), nor, for Python, as a module.
 */
function unused(files) {
  const said = new Map();
  const hear = (name, file) => {
    const seen = said.get(name);
    // Two callers are enough: the file itself and one other.
    if (!seen) said.set(name, [file]);
    else if (seen.length < 2 && seen[0] !== file) seen.push(file);
  };
  for (const file of files) {
    if (!READABLE.test(file) || NO_USE.test(file)) continue;
    const body = text(file) || "";
    for (const [name] of body.matchAll(NAMED)) hear(name.toLowerCase(), file);
    for (const [, name] of body.matchAll(/\/([\w.-]+)["'`]/g)) hear(name.toLowerCase(), file);
    if (file.endsWith(".py"))
      for (const [, names] of body.matchAll(/^\s*(?:from|import)\s+([\w., ]+)/gm))
        for (const name of names.split(/[\s,.]+/)) hear(`${name.toLowerCase()}.py`, file);
  }
  const called = (name, file) => (said.get(name) || []).some((other) => other !== file);
  return files.filter((file) => {
    if (!file.includes("/") || !CODE.test(file) || FOUND_BY_PLACE.test(file) || IN_PACK.test(file))
      return false;
    const base = path.posix.basename(file).toLowerCase();
    return !called(base, file) && !called(base.replace(/\.[^.]+$/, ""), file);
  });
}

/** What to do with a new file of FRIDAY's that has no row of its own. */
const HOW_TO_ADD =
  "a file or folder FRIDAY brings gets its row in PATHS (electron/friday-contract.cjs) first, then npm run arrange";
/** The record of a push to main that nobody expected (main-safety-recovery.yml): the workflow writes it, it is no source. */
const RECOVERY_RECORD = /^recovery\/[^/]+\.md$/;

/**
 * Files Git ignores although code of FRIDAY's names them: a new name in config/ or resources/ without a row. Nothing else
 * would tell, because `git add` passes them by. In the owner's folder such a file may be his; there the build names it and goes on.
 */
function unlisted(files = trackedFiles()) {
  if (!files || !fs.existsSync(path.join(root, ".git"))) return [];
  const tops = ["config", "resources"];
  const run = spawnSync("git", ["ls-files", "-z", "-o", "--", ...tops], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (run.error || run.status !== 0) return [];
  const open = run.stdout
    .split("\0")
    .filter((file) => file && tops.some((top) => contract.classOf(file).path === `${top}/`));
  if (!open.length) return [];
  const code = files.filter((file) => CODE.test(file) && !NO_USE.test(file)).map(text);
  // As a program writes a file name: at the end of a quoted text.
  return open.filter((file) => {
    const name = path.posix.basename(file);
    return code.some((body) => ['"', "'", "`"].some((end) => body?.includes(name + end)));
  });
}

/**
 * Are the lists an update reads complete (scripts/retired-files.cjs)? A file that left the tree is known by the history only,
 * so this asks where the whole history lies, and never on a hosted run: a pull request the repository's own automation
 * opens (one that restores an older state) must not fail on it.
 */
function retiredBehind(env = process.env) {
  if (env.CI || env.GITHUB_ACTIONS || !fs.existsSync(path.join(root, ".git"))) return 0;
  try {
    return require("./retired-files.cjs").listOf(root).added;
  } catch {
    return 0;
  }
}

/** Everything that is wrong with the tracked files: [{ rule, path, say }]. */
function faults(files = trackedFiles()) {
  const out = [];
  const add = (rule, at, say) => out.push({ rule, path: at, say });
  if (files) {
    const lower = new Map();
    const folders = new Set();
    for (const file of files) {
      if (RECOVERY_RECORD.test(file)) continue;
      const { kind, path: rule, about } = contract.classOf(file);
      if (kind === "unknown")
        add("class", file, `no row of PATHS says what it is: ${HOW_TO_ADD}, or take the file out`);
      else if (!contract.isHers(file))
        add(
          "place",
          file,
          `lies in a place that is not FRIDAY's (${rule}: ${about}): ${HOW_TO_ADD}, or move it to a place that is hers`,
        );
      if (STRAY_NAME.test(file)) add("name", file, "the name of a left-over or a copy");
      if (path.posix.basename(file) === ".gitkeep" && !PLACEHOLDERS.has(file))
        add("stray", file, "setup makes the folders; an empty one needs no file");
      const twin = lower.get(file.toLowerCase());
      if (twin) add("name", file, `differs from ${twin} only by capital letters`);
      lower.set(file.toLowerCase(), file);
      const parts = file.split("/").slice(0, -1);
      parts.forEach((_, i) => folders.add(parts.slice(0, i + 1).join("/")));
    }
    for (const folder of folders)
      if (!FOLDER_NAME.test(path.posix.basename(folder)))
        add("name", `${folder}/`, "a folder name is lower case with hyphens");
    for (const same of doubles(files))
      add("double", same[0], `same content as ${same.slice(1).join(", ")}`);
    const dead = new Set(unused(files));
    for (const file of dead)
      if (!Object.prototype.hasOwnProperty.call(USED_BY_HAND, file))
        add("unused", file, "no file of the product names it");
    for (const file of Object.keys(USED_BY_HAND)) {
      if (!files.includes(file))
        add("unused", file, "is in USED_BY_HAND but gone: take the line out");
      else if (!dead.has(file))
        add("unused", file, "is used now: take its line out of USED_BY_HAND");
    }
  }
  const seen = new Set();
  for (const { path: at, by, make } of contract.PATHS) {
    if (seen.has(at.toLowerCase())) add("table", at, "stands twice in PATHS");
    seen.add(at.toLowerCase());
    if (make && !by) add("table", at, "is made, but no file is named that uses it");
    if (by && !fs.existsSync(path.join(root, by)))
      add("table", at, `is used by ${by}, which is gone`);
  }
  for (const { file, now, want, lost } of generated())
    if (want === null)
      add(
        "generated",
        file,
        `the marks of its generated block are gone${lost?.length ? ` (${lost.join(", ")}: a folder that goes into the EXE needs its entry under extraResources with both marks)` : ""}`,
      );
    else if (now !== want) add("generated", file, "is not up to date: run npm run arrange");
  // The two default files an update copies into config/: a new version of one has to be known, or it passes for his edit.
  if (
    files &&
    fs.existsSync(path.join(root, ".git")) &&
    fs.existsSync(path.join(root, "electron", "seed-prints.json")) &&
    require("./retired-files.cjs").seedState(root).differs
  )
    add("generated", "electron/seed-prints.json", "is not up to date: run npm run arrange");
  // A folder the rulebook's map names has to be one PATHS knows.
  const map = (text("ARCHITECTURE.md") || "").split("Repo map\n")[1]?.split("\n## ")[0] || "";
  for (const line of map.split("\n").filter((one) => one.startsWith("|")))
    for (const [, name] of (line.split("|")[1] || "").matchAll(/`([^`]+\/)`/g))
      if (contract.classOf(name).kind === "unknown")
        add("map", name, "is named in the Repo map of ARCHITECTURE.md, but PATHS does not know it");
  return out;
}

/* ------------------------------------------------------------ the folders on the disk */

const IGNORE_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__"]);

/** Folders of the code that are missing: without them there is nothing to build. */
function missingFolders(manifest) {
  return manifest.trees.code.folders
    .concat(manifest.trees.capabilities.folders.filter((folder) => contract.isHers(folder)))
    .filter((folder) => !fs.existsSync(path.join(root, folder)));
}

/** Forbidden duplicates that came back into the checkout. */
function duplicates(manifest) {
  return (manifest.forbidden?.paths || [])
    .filter((p) => fs.existsSync(path.join(root, p)))
    .map((p) => ({ path: p, canonical: manifest.forbidden.canonical?.[p] || "—" }));
}

/** Compiled left-overs between FRIDAY's own files. The owner's folders are not looked into. */
function junk(manifest) {
  const globs = manifest.transient?.removeGlobs || [];
  const found = globs.filter((g) => !g.startsWith("**/") && fs.existsSync(path.join(root, g)));
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const at = posix(path.relative(root, full));
      if (entry.isDirectory()) {
        if (!IGNORE_DIRS.has(entry.name) && !contract.classOf(at).floor) walk(full);
      } else if (entry.isFile() && at.endsWith(".pyc") && globs.includes("**/*.pyc"))
        found.push(at);
    }
  };
  walk(root);
  return [...new Set(found)];
}

/** Removes everything inside a scratch folder, keeping the folder. */
function emptyFolder(folder) {
  const abs = path.join(root, folder);
  if (!fs.existsSync(abs)) return 0;
  const entries = fs.readdirSync(abs);
  for (const entry of entries) fs.rmSync(path.join(abs, entry), { recursive: true, force: true });
  return entries.length;
}

/** Full report used by the command and by the structure test. */
function inspect() {
  const manifest = loadManifest();
  return {
    manifest,
    missing: missingFolders(manifest),
    duplicates: duplicates(manifest),
    junk: junk(manifest),
    faults: faults(),
  };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const clean = args.has("--clean");
  if (clean || args.has("--fix")) {
    for (const part of generated())
      if (writePart(part)) console.log(`written from the contract: ${part.file}`);
    for (const item of junk(loadManifest()))
      fs.rmSync(path.join(root, item), { recursive: true, force: true });
    // A file that left the tree is entered in the list the update reads; only a clone with its whole history can tell. The
    // hosted repair of the documents (pr-validation.yml) may change documents only, so it leaves the list to the author.
    if (!process.env.GITHUB_ACTIONS)
      try {
        require("./retired-files.cjs").main(["--write"], root);
      } catch {
        /* a downloaded or shallow copy: the list it came with stands */
      }
  }
  if (clean) {
    let removed = 0;
    for (const folder of loadManifest().transient?.emptyDirs || []) removed += emptyFolder(folder);
    console.log(`cleaned ${removed} stale item(s) from transient folders`);
  }

  const report = inspect();
  for (const file of unlisted())
    report.faults.push({
      rule: "ignored",
      path: file,
      say: `code of FRIDAY's names it, but Git ignores it and it is not packed: ${HOW_TO_ADD}`,
    });
  const behind = retiredBehind();
  if (behind)
    report.faults.push({
      rule: "generated",
      path: "scripts/retired-files.json",
      say: `lacks ${behind} version(s) of files that left the tree: run npm run arrange`,
    });
  console.log(`folders declared : ${declaredFolders(report.manifest).length}`);
  console.log(`missing          : ${report.missing.length}`);
  console.log(`duplicates       : ${report.duplicates.length}`);
  console.log(`junk             : ${report.junk.length}`);
  console.log(`faults           : ${report.faults.length}`);
  for (const folder of report.missing) console.log(`  missing folder  ${folder}`);
  for (const dup of report.duplicates)
    console.log(`  duplicate       ${dup.path} → use ${dup.canonical}`);
  for (const item of report.junk) console.log(`  junk            ${item}`);
  // His own folder may hold an edit of his: it is named, and the build goes on.
  const lenient = args.has("--build");
  const word = lenient ? "notice" : "";
  for (const fault of report.faults)
    console.log(`  ${(word || fault.rule).padEnd(15)} ${fault.path}: ${fault.say}`);

  const ok =
    !report.missing.length &&
    !report.duplicates.length &&
    !report.junk.length &&
    (lenient || !report.faults.length);
  console.log(
    ok ? "project layout: arranged" : "project layout: not arranged (see the lines above)",
  );
  if (!ok) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = {
  root,
  loadManifest,
  writeManifestMirror,
  declaredFolders,
  trackedFiles,
  faults,
  unlisted,
  generated,
  inspect,
  SAME_ON_PURPOSE,
  USED_BY_HAND,
};
