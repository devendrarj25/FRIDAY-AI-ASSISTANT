// FRIDAY · architecture index.
//
// FRIDAY keeps a real map of its own project: every source file, which area it
// belongs to, its hash, and which other files it depends on. The map is what
// lets the impact engine decide whether a change can be hot-reloaded, needs a
// restart, or forces a rebuild — instead of guessing from the filename.
//
// The index is persisted to <root>/database/architecture-index.json so the next
// boot diffs against it (size and modified time, no hashing) rather than
// re-walking and re-reading a large workspace.
//
// Everything here is plain synchronous work meant for electron/scan-worker.cjs, except the
// disk writes, which are asynchronous so the main process never waits on them.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Worker } = require("node:worker_threads");

const { classify } = require("./importer.cjs");
const { SKIP_DIRS } = require("./workspace.cjs");

// 3: template-literal imports, Vite "?url" suffixes, and test fixtures are not broken edges.
// 4: relative Python imports count their dots; vendored and installed code is not checked.
// 5: a bounded walk (skip list, caps, "truncated"), the edges of each file kept next to it, and a revision counter.
const SCHEMA = 5;
const INDEX_FILE = path.join("database", "architecture-index.json");

/** The walk stops, and says so, at these limits. A source tree is far below all three. */
const WALK_CAPS = Object.freeze({ files: 60_000, dirs: 4000, ms: 20_000 });

// Folders that are never FRIDAY's source, at any depth: caches, vendor trees, build output and the
// tools' own folders. The workspace scan's list, plus what the importer and the packer leave behind.
const BUILD_OUTPUT_ROOT = new Set(["build", "out", "target"]);
const SKIP_ANYWHERE = new Set(
  [...SKIP_DIRS, "release", "dist-desktop", ".output", "coverage", "htmlcov"].filter(
    (name) => !BUILD_OUTPUT_ROOT.has(name),
  ),
);
// Folders of the FRIDAY root that hold the installed program, a runtime, models or the owner's own data.
// Only the top level is skipped: "src/lib/friday/memory" is source.
const SKIP_AT_ROOT = new Set([
  ...BUILD_OUTPUT_ROOT,
  "app",
  "runtime",
  "memory",
  "cache",
  "logs",
  "backup",
  "backups",
  "temporary",
  "database",
  "updates",
  "sandbox",
  "downloads",
  "toolchain",
  "conversations",
  "brain-data",
]);

// Only text sources are parsed for edges; everything else is tracked by hash.
const PARSED = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".cjs",
  ".mjs",
  ".py",
  ".json",
  ".yml",
  ".yaml",
]);
const CODE_EXT = [".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs"];
const MAX_PARSE_BYTES = 512 * 1024;

const norm = (p) => String(p || "").replace(/\\/g, "/");
const hash = (buffer) => crypto.createHash("sha1").update(buffer).digest("hex");

function readText(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size > MAX_PARSE_BYTES) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** Resolve a relative JS/TS specifier the way the bundler would. */
function resolveRelative(fromRel, spec, files) {
  const base = norm(path.posix.join(path.posix.dirname(fromRel), spec));
  const candidates = [base];
  for (const ext of CODE_EXT) candidates.push(`${base}${ext}`, `${base}/index${ext}`);
  candidates.push(`${base}.json`, `${base}.css`);
  return candidates.find((c) => files.has(c)) || null;
}

/** Resolve an "@/..." alias (Vite maps it to src/). */
function resolveAlias(spec, files) {
  const rel = `src/${spec.slice(2)}`;
  const candidates = [rel];
  for (const ext of CODE_EXT) candidates.push(`${rel}${ext}`, `${rel}/index${ext}`);
  candidates.push(`${rel}.css`, `${rel}.json`);
  return candidates.find((c) => files.has(c)) || null;
}

/** Resolve a Python import inside the kernel package. */
function resolvePython(fromRel, spec, files) {
  let dir = path.posix.dirname(fromRel);
  const asFile = `${dir}/${spec.replace(/\./g, "/")}.py`;
  if (files.has(asFile)) return asFile;
  const asPkg = `${dir}/${spec.replace(/\./g, "/")}/__init__.py`;
  return files.has(asPkg) ? asPkg : null;
}

const JS_IMPORT =
  /(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const TEST_FILE = /(^|\/)(__tests__|tests)\/|\.test\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.py$/;
// Code that was installed or downloaded, not written here (an embedded Python's Lib, a
// package cache, the installed app's own resources). Its imports are the vendor's business,
// so an unresolved one is not a broken import of this project.
const VENDORED =
  /(^|\/)(site-packages|Lib|runtime|cache|App|resources|sandbox|models|toolchain|python-embed)\//;
const PY_IMPORT = /^\s*(?:from\s+([.\w]+)\s+import|import\s+([.\w]+))/gm;

/**
 * Extract outgoing edges for one file.
 * Returns { deps: [relative paths], external: [package names], missing: [specs] }.
 */
/**
 * Template literals hold code FRIDAY writes for a child process or a
 * generated file (an agent runner script, the route-tree footer). Those are
 * not this file's imports, so their contents are blanked before matching.
 */
function withoutTemplates(text) {
  return String(text || "").replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``");
}

function extractEdges(rel, files, root, known) {
  const ext = path.extname(rel).toLowerCase();
  if (!PARSED.has(ext)) return { deps: [], external: [], missing: [] };
  // A caller that already read the file passes its text, so the file is read once.
  const text = typeof known === "string" ? known : readText(path.join(root, rel));
  if (!text) return { deps: [], external: [], missing: [] };

  const deps = new Set();
  const external = new Set();
  // Tests are not shipped. They load modules by path strings relative to
  // electron/ or scripts/ and feed deliberately missing specifiers as
  // fixtures, so an unresolved one there is not a broken import.
  const missing = new Set();
  const isTest = TEST_FILE.test(rel);

  if ([".ts", ".tsx", ".js", ".jsx", ".cjs", ".mjs"].includes(ext)) {
    for (const match of withoutTemplates(text).matchAll(JS_IMPORT)) {
      // Vite asset suffixes ("./styles.css?url", "./font.ttf?inline") name the file before "?".
      const spec = (match[1] || match[2] || match[3] || "").replace(/\?[\w=&-]*$/, "");
      if (!spec) continue;
      if (spec.startsWith(".")) {
        const target = resolveRelative(rel, spec, files);
        if (target) deps.add(target);
        else if (!/\.(css|svg|png|jpg|json)$/i.test(spec)) missing.add(spec);
      } else if (spec.startsWith("@/")) {
        const target = resolveAlias(spec, files);
        if (target) deps.add(target);
        else missing.add(spec);
      } else if (!spec.startsWith("node:")) {
        external.add(
          spec
            .split("/")
            .slice(0, spec.startsWith("@") ? 2 : 1)
            .join("/"),
        );
      }
    }
  } else if (ext === ".py") {
    for (const match of text.matchAll(PY_IMPORT)) {
      const spec = match[1] || match[2];
      if (!spec) continue;
      if (spec.startsWith(".")) {
        // One dot is this package, each further dot goes one folder up.
        const dots = spec.match(/^\.+/)[0].length;
        const name = spec.slice(dots);
        const up = Array(dots - 1)
          .fill("..")
          .join("/");
        const from = up ? path.posix.join(path.posix.dirname(rel), up, "x.py") : rel;
        // "from . import x" names no module here: the package itself is the target.
        if (!name) continue;
        const target = resolvePython(from, name, files);
        if (target) deps.add(target);
        else missing.add(spec);
      } else {
        const target = resolvePython(rel, spec, files);
        if (target) deps.add(target);
        else external.add(spec.split(".")[0]);
      }
    }
  } else if (rel === "package.json") {
    const pkg = (() => {
      try {
        return JSON.parse(text);
      } catch {
        return {};
      }
    })();
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
      external.add(name);
    }
  } else if (rel === "electron-builder.yml") {
    for (const match of text.matchAll(/(?:^|\s)-\s*["']?([\w./-]+\/\*\*?[\w./*-]*)["']?/g)) {
      external.add(`builder:${match[1]}`);
    }
  }

  return {
    deps: [...deps],
    external: [...external],
    missing: isTest || VENDORED.test(rel) ? [] : [...missing],
  };
}

/** Entry points that force a rebuild whenever anything reachable from them changes. */
const ENTRY_POINTS = [
  "electron/main.cjs",
  "electron/preload.cjs",
  "src/renderer/main.tsx",
  "src/router.tsx",
  "src/server.ts",
  "src/start.ts",
  "kernel/main.py",
  "package.json",
  "electron-builder.yml",
  "vite.config.ts",
];

const entryTop = (rel) => rel.split("/", 1)[0].toLowerCase();
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// "models" holds the model tree's source (models/index.ts) next to downloaded weights in an installed root: only
// files the index can parse are listed there.
const SOURCE_ONLY_AT_ROOT = new Set(["models"]);

/** Any folder that starts with a dot is a tool's own (".git", ".cursor", ".friday-dev", ".venv") except ".github". */
function skipFolder(name, atRoot) {
  const lower = name.toLowerCase();
  if (lower.startsWith(".")) return lower !== ".github";
  return SKIP_ANYWHERE.has(lower) || (atRoot && SKIP_AT_ROOT.has(lower));
}

/**
 * Walk the workspace for source files, in a stable order (folders by name, depth first), one stat per file.
 * Skips the folders that are not FRIDAY's source and stops at the caps (files, folders, milliseconds) with
 * `truncated` naming the cap that was hit, so a huge or runaway tree can never hang the app.
 * Returns { files: [{ rel, full, size, mtime }], truncated: null | "files" | "dirs" | "time" }.
 */
function walkSource(root, options = {}) {
  const caps = { ...WALK_CAPS, ...options.caps };
  const now = options.now || Date.now;
  const started = now();
  const files = [];
  const stack = [{ dir: root, rel: "" }];
  let dirs = 0;
  let truncated = null;

  while (stack.length && !truncated) {
    const { dir, rel } = stack.pop();
    dirs += 1;
    if (dirs > caps.dirs) {
      truncated = "dirs";
      break;
    }
    if (now() - started > caps.ms) {
      truncated = "time";
      break;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort(byName);
    const folders = [];
    for (const entry of entries) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipFolder(entry.name, !rel))
          folders.push({ dir: path.join(dir, entry.name), rel: entryRel });
        continue;
      }
      if (!entry.isFile()) continue;
      if (
        SOURCE_ONLY_AT_ROOT.has(entryTop(entryRel)) &&
        !PARSED.has(path.extname(entry.name).toLowerCase())
      ) {
        continue;
      }
      if (files.length >= caps.files) {
        truncated = "files";
        break;
      }
      if ((files.length & 255) === 255 && now() - started > caps.ms) {
        truncated = "time";
        break;
      }
      const full = path.join(dir, entry.name);
      try {
        const stat = fs.statSync(full);
        files.push({ rel: entryRel, full, size: stat.size, mtime: stat.mtimeMs });
      } catch {
        /* vanished mid-walk */
      }
    }
    for (let i = folders.length - 1; i >= 0; i -= 1) stack.push(folders[i]);
  }
  return { files, truncated };
}

/** Text kept between the read for the hash and the edge pass, in bytes: past it a file is read again. */
const KEEP_TEXT_BYTES = 64 * 1024 * 1024;

/**
 * Walk the workspace and produce the full index.
 * Runs off the UI thread (see electron/scan-worker.cjs).
 * `options.previous` (a stored index of this root) lets a file whose size and modified time are unchanged keep its
 * stored hash and, while the set of files is unchanged, its stored edges, so an unchanged tree is not read at all.
 */
function buildIndex(root, options = {}) {
  if (!root || !fs.existsSync(root)) throw new Error("No FRIDAY workspace is selected.");
  const previous =
    options.previous?.schema === SCHEMA && options.previous.root === root ? options.previous : null;
  const walked = options.walked || walkSource(root, options);
  const files = new Map();
  const texts = new Map();
  let kept = 0;

  const sameNames =
    Boolean(previous) &&
    Object.keys(previous.files).length === walked.files.length &&
    walked.files.every((entry) => previous.files[entry.rel]);

  for (const entry of walked.files) {
    const before = previous?.files[entry.rel];
    const unchanged = Boolean(before) && before.size === entry.size && before.mtime === entry.mtime;
    const { area, hot } = unchanged ? before : classify(entry.rel);
    let digest = null;
    if (unchanged) digest = before.hash ?? null;
    else if (entry.size <= MAX_PARSE_BYTES) {
      try {
        const buffer = fs.readFileSync(entry.full);
        digest = hash(buffer);
        if (
          PARSED.has(path.extname(entry.rel).toLowerCase()) &&
          kept + buffer.length <= KEEP_TEXT_BYTES
        ) {
          kept += buffer.length;
          texts.set(entry.rel, buffer.toString("utf8"));
        }
      } catch {
        /* vanished mid-walk */
      }
    }
    files.set(entry.rel, { area, hot, size: entry.size, mtime: entry.mtime, hash: digest });
  }

  const names = new Set(files.keys());
  const edges = {};
  const reverse = {};
  const broken = [];
  const externals = new Set();

  for (const rel of names) {
    const info = files.get(rel);
    const before = previous?.files[rel];
    const reuse = sameNames && before && before.size === info.size && before.mtime === info.mtime;
    const found = reuse
      ? {
          deps: previous.edges[rel] || [],
          external: before.external || [],
          missing: before.missing || [],
        }
      : extractEdges(rel, names, root, texts.get(rel));
    texts.delete(rel);
    if (found.external.length) info.external = found.external;
    if (found.missing.length) info.missing = found.missing;
    if (found.deps.length) edges[rel] = found.deps;
    for (const dep of found.deps) (reverse[dep] ??= []).push(rel);
    for (const pkg of found.external) externals.add(pkg);
    for (const spec of found.missing) broken.push({ file: rel, specifier: spec });
  }

  return {
    schema: SCHEMA,
    root,
    at: Date.now(),
    rev: 0,
    truncated: walked.truncated,
    totals: { files: files.size, edges: Object.keys(edges).length, broken: broken.length },
    files: Object.fromEntries(files),
    edges,
    reverse,
    broken,
    externals: [...externals].sort(),
    entryPoints: ENTRY_POINTS.filter((e) => names.has(e)),
  };
}

function indexPath(root) {
  return path.join(root, INDEX_FILE);
}

/** What is on disk, by file: the revision last read or written, so an unchanged index is never written again. */
const onDisk = new Map();
const revisionOf = (index) => `${index.at}:${index.rev || 0}`;

function accept(root, text) {
  const parsed = JSON.parse(text);
  if (parsed?.schema !== SCHEMA || parsed.root !== root) return null;
  onDisk.set(indexPath(root), revisionOf(parsed));
  return parsed;
}

function loadIndex(root) {
  try {
    return accept(root, fs.readFileSync(indexPath(root), "utf8"));
  } catch {
    return null;
  }
}

/** The same read without holding the thread for the file read. */
async function loadIndexAsync(root) {
  try {
    return accept(root, await fs.promises.readFile(indexPath(root), "utf8"));
  } catch {
    return null;
  }
}

let writes = Promise.resolve();
let writeCount = 0;

async function writeIndex(index) {
  const file = indexPath(index.root);
  const revision = revisionOf(index);
  if (onDisk.get(file) === revision) return file;
  const temp = `${file}.${process.pid}.${(writeCount += 1)}.tmp`;
  try {
    const text = JSON.stringify(index);
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(temp, text);
    await fs.promises.rename(temp, file);
    onDisk.set(file, revision);
    return file;
  } catch {
    await fs.promises.rm(temp, { force: true }).catch(() => {});
    return null;
  }
}

/**
 * Write the index through a temporary file and a rename, one write at a time, and only when it changed since it was
 * last read or written. Resolves to the file, or null when the disk refused.
 */
function saveIndex(index) {
  const run = writes.then(() => writeIndex(index));
  writes = run;
  return run;
}

/**
 * Re-read only the paths that changed and patch the index in place. A path whose size and modified time match the index
 * is not read. Returns { index, changes: [{ path, state, area, hot }], refreshed } where `refreshed` counts files whose
 * time moved but whose content did not (the new time is recorded, so the next boot does not read them again).
 */
function updateIndex(index, relatives) {
  const root = index.root;
  const changes = [];
  let refreshed = 0;
  const names = new Set(Object.keys(index.files));
  const dropBroken = (rel) => {
    index.broken = (index.broken || []).filter((item) => item.file !== rel);
  };
  for (const raw of relatives) {
    const rel = norm(raw).replace(/^\/+/, "");
    if (!rel) continue;
    const full = path.join(root, rel);
    const before = index.files[rel];
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      stat = null;
    }
    if (!stat) {
      if (before) {
        delete index.files[rel];
        delete index.edges[rel];
        dropBroken(rel);
        names.delete(rel);
        changes.push({ path: rel, state: "deleted", area: before.area, hot: before.hot });
      }
      continue;
    }
    if (!stat.isFile()) continue;
    if (before && before.size === stat.size && before.mtime === stat.mtimeMs) continue;
    let buffer = null;
    if (stat.size <= MAX_PARSE_BYTES) {
      try {
        buffer = fs.readFileSync(full);
      } catch {
        continue;
      }
    }
    const digest = buffer ? hash(buffer) : null;
    if (before && before.hash && digest && before.hash === digest) {
      before.size = stat.size;
      before.mtime = stat.mtimeMs;
      refreshed += 1;
      continue;
    }
    const { area, hot } = classify(rel);
    const info = { area, hot, size: stat.size, mtime: stat.mtimeMs, hash: digest };
    names.add(rel);
    const text =
      buffer && PARSED.has(path.extname(rel).toLowerCase()) ? buffer.toString("utf8") : null;
    const { deps, external, missing } = extractEdges(rel, names, root, text);
    if (external.length) info.external = external;
    if (missing.length) info.missing = missing;
    index.files[rel] = info;
    if (deps.length) index.edges[rel] = deps;
    else delete index.edges[rel];
    dropBroken(rel);
    for (const spec of missing) index.broken.push({ file: rel, specifier: spec });
    changes.push({ path: rel, state: before ? "changed" : "added", area, hot });
  }

  if (changes.length || refreshed) {
    index.rev = (index.rev || 0) + 1;
    index.at = Date.now();
  }
  if (changes.length) {
    // Reverse map is cheap to rebuild from the (already in-memory) edge table.
    const reverse = {};
    for (const [from, deps] of Object.entries(index.edges)) {
      for (const dep of deps) (reverse[dep] ??= []).push(from);
    }
    index.reverse = reverse;
    index.externals = [
      ...new Set(Object.values(index.files).flatMap((info) => info.external || [])),
    ].sort();
    index.totals = {
      files: Object.keys(index.files).length,
      edges: Object.keys(index.edges).length,
      broken: (index.broken || []).length,
    };
  }
  return { index, changes, refreshed };
}

/** What changed between two indexes of one root. Deleted files are only named when `after` saw the whole tree. */
function changesBetween(before, after) {
  const changes = [];
  for (const [rel, info] of Object.entries(after.files)) {
    const old = before.files[rel];
    if (!old) changes.push({ path: rel, state: "added", area: info.area, hot: info.hot });
    else if (old.hash !== info.hash || (!old.hash && old.mtime !== info.mtime)) {
      changes.push({ path: rel, state: "changed", area: info.area, hot: info.hot });
    }
  }
  if (!after.truncated) {
    for (const [rel, old] of Object.entries(before.files)) {
      if (!after.files[rel])
        changes.push({ path: rel, state: "deleted", area: old.area, hot: old.hot });
    }
  }
  return changes;
}

/**
 * Compare a stored index with the disk using one bounded walk and file sizes and modified times only; nothing is hashed
 * unless its size or time moved. When files were added or removed the index is rebuilt (the edges of other files may
 * change), reusing every stored hash and edge it can; otherwise only the moved files are patched.
 * Returns { index, changes, dirty } where `dirty` says the index differs from the stored one and needs saving.
 */
function diffIndex(stored, root, options = {}) {
  const walked = walkSource(root, options);
  const seen = new Set();
  const moved = [];
  let namesChanged = false;
  for (const entry of walked.files) {
    seen.add(entry.rel);
    const before = stored.files[entry.rel];
    if (!before) namesChanged = true;
    else if (before.size !== entry.size || before.mtime !== entry.mtime) moved.push(entry.rel);
  }
  if (!walked.truncated) {
    for (const rel of Object.keys(stored.files)) if (!seen.has(rel)) namesChanged = true;
  }
  const truncatedChanged = (stored.truncated || null) !== walked.truncated;

  if (namesChanged || truncatedChanged) {
    const built = buildIndex(root, { previous: stored, walked });
    built.rev = (stored.rev || 0) + 1;
    return { index: built, changes: changesBetween(stored, built), dirty: true };
  }
  if (!moved.length) return { index: stored, changes: [], dirty: false };
  const { changes, refreshed } = updateIndex(stored, moved);
  return { index: stored, changes, dirty: changes.length > 0 || refreshed > 0 };
}

/** The numbers and lists the Self page and the diagnosis read. `truncated` is the cap that ended the walk, or null. */
function summarizeIndex(index) {
  if (!index) return null;
  const areas = {};
  for (const info of Object.values(index.files)) areas[info.area] = (areas[info.area] || 0) + 1;
  return {
    at: index.at,
    root: index.root,
    totals: index.totals,
    areas,
    entryPoints: index.entryPoints,
    broken: (index.broken || []).slice(0, 20),
    externals: (index.externals || []).length,
    truncated: index.truncated || null,
  };
}

/**
 * Run one scan-worker job off the main thread and resolve to its result. A worker that fails, stops without
 * answering, or cannot start rejects.
 */
function runScanJob(data) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(result);
    };
    let worker;
    try {
      worker = new Worker(path.join(__dirname, "scan-worker.cjs"), { workerData: data });
    } catch (error) {
      finish(error);
      return;
    }
    worker.once("message", (message) =>
      message?.ok
        ? finish(null, message.result)
        : finish(new Error(message?.error || "scan failed")),
    );
    worker.once("error", (error) => finish(error));
    worker.once("exit", (code) => finish(new Error(`Scan worker stopped (${code})`)));
  });
}

module.exports = {
  SCHEMA,
  WALK_CAPS,
  ENTRY_POINTS,
  walkSource,
  buildIndex,
  diffIndex,
  loadIndex,
  loadIndexAsync,
  saveIndex,
  updateIndex,
  summarizeIndex,
  runScanJob,
  extractEdges,
  withoutTemplates,
  indexPath,
};
