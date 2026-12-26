#!/usr/bin/env node
/**
 * FRIDAY · built-in capability manifest (resources/builtins.json).
 *
 * The installer ships every agent, skill, tool, module, plugin and workflow
 * template inside the program folder. This file is the build-time record of
 * exactly what shipped, so the app can tell a built-in from a copy the owner
 * made and report what an update changed without touching the owner's trees.
 *
 *   { schema: 1, release: "<four-part>",
 *     trees: { <tree>: [{ id, segment, path, version, sha256 }] },
 *     files: { "<path inside resources>": "<bytes> <sha256>" } }
 *
 * `files` is every file beside app.asar, as its bytes are (scripts/pack-plan.cjs filesOf), so FRIDAY can say which of her own
 * files is missing or changed; only the build writes it, and a manifest without it still works. What the plan leaves out of
 * the EXE (a file of the owner's between hers) is in neither list.
 *
 * Deterministic on purpose: no timestamp, ids sorted, text hashed with LF line
 * ends. A local CMD build and every workflow run this one generator, so they
 * write the same bytes for the same tree.
 *
 * sha256 is the SHA-256 of the sorted "relpath\0filehash\n" lines of the item
 * folder (a flat manifest is its one file).
 *
 *   node scripts/builtins-manifest.cjs --app-root <resources> --out <file> [--release 1.2.3.4]
 *   node scripts/builtins-manifest.cjs --app-root <resources> --verify <file>
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const capabilities = require("../electron/capabilities.cjs");
const builtinsSync = require("../electron/builtins-sync.cjs");
const engine = require("./release-engine.cjs");
const { filesOf, fileSha } = require("./pack-plan.cjs");

const SCHEMA = 1;
const ROOT = path.resolve(__dirname, "..");

/** Trees that are not capability content of the program folder. */
const SKIPPED_TREES = new Set(["models"]);
/** Folders that hold the owner's runs and state, never shipped content. */
const USER_STATE_SEGMENTS = { workflows: new Set(["active", "schedules", "history"]) };
/**
 * The starter kit the app seeds into a checkout that is also the FRIDAY folder (src/lib/friday/capability-seed.ts), as
 * `<segment>/<id>` per tree. The same ids are in .gitignore, and in the electron-builder.yml filters by item or with the
 * whole owner folder they lie in, so the manifest and the package agree (core/__tests__/builtins-manifest.test.ts keeps the three equal). Every tool is a tracked, shipped
 * toolkit; the tools listed are what older starter kits seeded (RETIRED_SEED_ITEMS). plugins/data is runtime data,
 * not an item, but never ships either.
 */
const USER_STATE_ITEMS = {
  agents: [
    "installed/data-agent",
    "installed/learning-agent",
    "installed/monitor-agent",
    "installed/planner-agent",
    "installed/research-agent",
    "installed/writer-agent",
  ],
  modules: ["ai/prompt-library", "ai/rag-index", "ai/speech-notes", "system/usage-analytics"],
  // Seeded by an older starter kit: what they did is in the toolkits now (RETIRED_SEED_ITEMS).
  plugins: [
    "installed/env-doctor",
    "installed/hash-kit",
    "installed/json-tools",
    "installed/math-kit",
    "installed/password-kit",
    "installed/text-tools",
    "installed/time-tools",
    "installed/uuid-kit",
    "data",
  ],
  skills: [
    "custom/code.review",
    "custom/csv.parse",
    "custom/data.stats",
    "custom/docs.markdown-outline",
    "custom/files.find-duplicates",
    "custom/files.tree",
    "custom/git.repo-status",
    "custom/json.transform",
    "custom/memory.digest",
    "custom/net.latency",
    "custom/system.disk-usage",
    "custom/system.process-report",
    "custom/text.keywords",
    "custom/text.summarise",
    "custom/time.schedule-plan",
    "custom/web.extract-links",
    "custom/web.readable",
    "custom/web.rss",
  ],
  // The starter kit seeds no tool any more (the tools ship as toolkits); a FRIDAY folder seeded by an older kit may
  // still hold these, which stay the owner's and never ship (RETIRED_SEED_ITEMS).
  tools: [
    "developer/log-tailer",
    "filesystem/fs-archive",
    "filesystem/fs-search",
    "network/http-client",
    "system/clipboard",
  ],
  workflows: [
    "templates/inbox-triage",
    "templates/morning-briefing",
    "templates/research-brief",
    "templates/workspace-cleanup",
  ],
};

/** Items an older starter kit seeded that the current one no longer does: still the owner's, still never shipped. */
const RETIRED_SEED_ITEMS = {
  agents: USER_STATE_ITEMS.agents,
  skills: USER_STATE_ITEMS.skills,
  tools: USER_STATE_ITEMS.tools,
  plugins: USER_STATE_ITEMS.plugins.filter((item) => item !== "data"),
  modules: ["ai/prompt-library", "ai/rag-index", "ai/speech-notes"],
  workflows: USER_STATE_ITEMS.workflows,
};

/** True for an item folder (or anything inside one) the seed wrote, given its path under the program folder. */
function isUserStateItem(tree, relPath) {
  const inside = String(relPath).split(path.sep).join("/");
  return (USER_STATE_ITEMS[tree] || []).some((item) => {
    const full = `${tree}/${item}`;
    return inside === full || inside.startsWith(`${full}/`);
  });
}

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const posix = (value) => value.split(path.sep).join("/");

/** Text hashes the same with CRLF or LF (a Windows checkout may rewrite it). */
function fileHash(file) {
  const data = fs.readFileSync(file);
  if (data.subarray(0, 8000).includes(0)) return sha256(data);
  return sha256(Buffer.from(data.toString("latin1").replace(/\r\n/g, "\n"), "latin1"));
}

function collect(dir, rel, out, isLeft) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    // The one ignore list of electron/builtins-sync.cjs: caches and OS droppings are not content.
    if (builtinsSync.isIgnored(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    if (isLeft(full)) continue;
    if (entry.isDirectory()) collect(full, name, out, isLeft);
    else if (entry.isFile()) out.push([name, fileHash(full)]);
  }
}

function itemHash(target, isLeft = () => false) {
  const files = [];
  if (fs.statSync(target).isDirectory()) collect(target, "", files, isLeft);
  else files.push([path.basename(target), fileHash(target)]);
  files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return sha256(files.map(([rel, hash]) => `${rel}\0${hash}\n`).join(""));
}

function defaultRelease() {
  return engine.readCanonicalIdentity({ root: ROOT })?.releaseVersion || "";
}

/**
 * The manifest object for one program folder (resources root or checkout). With the plan of a build (pack-plan.cjs planOf)
 * it names what that build packs, `files` included.
 */
function generate(appRoot, { release = defaultRelease(), plan = null } = {}) {
  const root = path.resolve(appRoot);
  const left = new Set((plan?.left || []).map((name) => name.replace(/\/$/, "")));
  const isLeft = (full) => left.has(posix(path.relative(root, full)));
  const isInLeft = (full) => {
    for (let at = full; at.length > root.length; at = path.dirname(at)) if (isLeft(at)) return true;
    return false;
  };
  // Every file and folder the plan packs, by its name in the source folder.
  const packed = plan && new Set();
  for (const set of plan?.sets || [])
    for (const name of set.files)
      for (
        let at = name ? `${set.from}/${name}` : set.from;
        at !== ".";
        at = path.posix.dirname(at)
      )
        packed.add(at);
  const trees = {};
  for (const tree of Object.keys(capabilities.TREES))
    if (!SKIPPED_TREES.has(tree)) trees[tree] = [];
  const seen = new Map();
  // The owner's own folders are passed by whole (electron/friday-contract.cjs OWNER_SEGMENTS): nothing that ships lies there.
  for (const item of capabilities.scanRoot(root, "app", [root], { shippedOnly: true })) {
    if (SKIPPED_TREES.has(item.tree)) continue;
    if (USER_STATE_SEGMENTS[item.tree]?.has(item.segment)) continue;
    if (isUserStateItem(item.tree, path.relative(root, item.path))) continue;
    // A place FRIDAY left (modules/ui) still holds her old items after an update; the pack leaves it out, so this does too.
    if (packed && !packed.has(posix(path.relative(root, item.path)))) continue;
    if (left.size && isInLeft(item.path)) continue;
    if (item.id !== item.id.toLowerCase())
      throw new Error(`built-in id must be lowercase: ${item.id}`);
    const key = item.id.toLowerCase();
    if (seen.has(key))
      throw new Error(
        `duplicate built-in id (compared without case): ${item.id} and ${seen.get(key)}`,
      );
    seen.set(key, item.id);
    trees[item.tree].push({
      id: item.id,
      segment: item.segment,
      path: posix(path.relative(root, item.path)),
      version: item.version,
      sha256: itemHash(item.path, isLeft),
    });
  }
  for (const list of Object.values(trees))
    list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    schema: SCHEMA,
    release: String(release),
    trees,
    ...(plan ? { files: filesOf(plan) } : {}),
  };
}

/** Generate and write atomically; returns what was written. */
function write(appRoot, outFile, options) {
  const manifest = generate(appRoot, options);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const temp = `${outFile}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(temp, outFile);
  return manifest;
}

/** What differs between `files` of a manifest and the folder it describes: missing, changed, or there without a line. */
function filesDrift(appRoot, files) {
  const problems = [];
  for (const [name, said] of Object.entries(files)) {
    const full = path.join(appRoot, name);
    let size = -1;
    try {
      size = fs.statSync(full).size;
    } catch {
      problems.push(`missing file: ${name}`);
      continue;
    }
    const [bytes, hash] = String(said).split(" ");
    if (Number(bytes) !== size || hash !== fileSha(full)) problems.push(`file differs: ${name}`);
  }
  // The folders the manifest names hold nothing else (the program runs from them, so Python's caches are passed by).
  const known = new Set(Object.keys(files).map((name) => name.toLowerCase()));
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(appRoot, rel), { withFileTypes: true })) {
      if (builtinsSync.isIgnored(entry.name)) continue;
      const name = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(name);
      else if (!known.has(name.toLowerCase())) problems.push(`not in builtins.json: ${name}`);
    }
  };
  const tops = new Set(
    Object.keys(files)
      .filter((name) => name.includes("/"))
      .map((name) => name.split("/")[0]),
  );
  for (const top of tops) if (fs.existsSync(path.join(appRoot, top))) walk(top);
  return problems;
}

/** Compare a written builtins.json with the tree it should describe. */
function verify(appRoot, file) {
  let recorded;
  try {
    recorded = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { ok: false, problems: [`cannot read ${file}: ${error.message}`] };
  }
  if (!recorded || recorded.schema !== SCHEMA || typeof recorded.trees !== "object")
    return { ok: false, problems: [`${file} is not a schema ${SCHEMA} built-ins manifest`] };
  let actual;
  try {
    actual = generate(appRoot, { release: recorded.release });
  } catch (error) {
    return { ok: false, problems: [error.message] };
  }
  const index = (manifest) => {
    const map = new Map();
    for (const list of Object.values(manifest.trees || {}))
      for (const entry of list) map.set(entry.id, entry);
    return map;
  };
  const want = index(recorded);
  const have = index(actual);
  const problems = [];
  for (const [id, entry] of want) {
    const found = have.get(id);
    if (!found) problems.push(`missing from the tree: ${id}`);
    else if (found.sha256 !== entry.sha256) problems.push(`content differs: ${id}`);
    else if (found.version !== entry.version || found.path !== entry.path)
      problems.push(`record differs: ${id}`);
  }
  for (const id of have.keys()) if (!want.has(id)) problems.push(`not in builtins.json: ${id}`);
  if (recorded.files && typeof recorded.files === "object")
    problems.push(...filesDrift(path.resolve(appRoot), recorded.files));
  return { ok: problems.length === 0, problems };
}

module.exports = {
  SCHEMA,
  USER_STATE_SEGMENTS,
  USER_STATE_ITEMS,
  RETIRED_SEED_ITEMS,
  isUserStateItem,
  generate,
  write,
  verify,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const appRoot = flag("app-root") || ROOT;
  try {
    const check = flag("verify");
    if (check) {
      const result = verify(appRoot, check);
      for (const problem of result.problems) console.error(`[FRIDAY] ${problem}`);
      if (!result.ok) process.exit(1);
      console.log(`[FRIDAY] ok       builtins.json matches ${appRoot}`);
    } else {
      const out = flag("out") || path.join(appRoot, "builtins.json");
      const release = flag("release");
      const manifest = write(appRoot, out, release ? { release } : undefined);
      const total = Object.values(manifest.trees).reduce((sum, list) => sum + list.length, 0);
      console.log(`[FRIDAY] ok       builtins.json: ${total} built-ins for v${manifest.release}`);
    }
  } catch (error) {
    console.error(`[FRIDAY] builtins manifest failed: ${error.message}`);
    process.exit(1);
  }
}
