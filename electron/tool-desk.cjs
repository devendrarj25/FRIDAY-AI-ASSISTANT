/**
 * FRIDAY · bringing a capability of any kind in from outside, and bringing its next version in later (main process).
 *
 * Dropped paths, a git or GitHub address and a pack address all end in the one import path of main.cjs
 * (`installClassifiedSource` → `installCapabilityPayload` → capabilities.installPack → the sandbox check). This module
 * only decides what may enter that path, remembers where a tool came from, and compares that source with the installed
 * copy. Every owner (the scanner, the pack reader, git, the installer) is passed in; nothing here throws at the page.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const kinds = require("./capability-kinds.cjs");
const { versionGreater } = require("./capabilities.cjs");

const MAX_DROPPED = 20;
/** A dropped folder above this is somebody's disk, not a tool. */
const MAX_FOLDER_FILES = 5_000;
const MAX_FOLDER_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_BYTES = 200 * 1024 * 1024;
const MAX_PACK_JSON_BYTES = 4 * 1024 * 1024;
const noSource = (noun) =>
  `FRIDAY does not know where this ${noun} came from, so it cannot look for an update. Import the new version instead.`;
const NO_SOURCE = noSource("tool");

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const messageOf = (error) => String(error?.message || error);

/** What a new version changes (tool-pack.cjs diffPacks), as short lines the owner reads before he says yes. */
function describeDiff(diff) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const lines = [];
  const say = (label, values) => {
    if (values.length) lines.push(`${label}: ${values.slice(0, 8).join(", ")}.`);
  };
  say("New actions", list(diff?.addedActions));
  say("Removed actions", list(diff?.removedActions));
  say(
    "Stricter now",
    list(diff?.raisedTiers).map((row) => `${row.action} (${row.from} to ${row.to})`),
  );
  say("New permissions", list(diff?.newPermissions));
  say("New hosts", list(diff?.newHosts));
  return lines;
}

/** A network or device path (`\\server\share`, `\\?\…`, `\\.\…`, `//server/…`). Reading one can sign in to a server. */
const isNetworkPath = (value) => /^[\\/]{2}/.test(String(value || ""));

/** Too many files or bytes below a folder, or "". Links are not followed; it stops as soon as the answer is known. */
function folderTooLarge(dir, noun) {
  const waiting = [dir];
  let files = 0;
  let bytes = 0;
  while (waiting.length) {
    let entries = [];
    try {
      entries = fs.readdirSync(waiting.pop(), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.isSymbolicLink())
        continue;
      const full = path.join(entry.parentPath, entry.name);
      if (entry.isDirectory()) {
        waiting.push(full);
        continue;
      }
      files += 1;
      try {
        bytes += fs.statSync(full).size;
      } catch {
        /* a file that went away counts as nothing */
      }
      if (files > MAX_FOLDER_FILES || bytes > MAX_FOLDER_BYTES)
        return `It holds too many files to be a ${noun}. Drop the ${noun}'s own folder.`;
    }
  }
  return "";
}

/**
 * One dropped path, checked: `{ ok, path, type: "zip" | "folder" }` or the reason it is not taken. Only a zip, a manifest
 * (tool.json, SKILL.md, …) or a folder on this PC; a link is judged by where it really leads. A manifest beside its code
 * stands for its folder. `tree` is the kind of the page it was dropped on.
 */
function checkDroppedPath(value, { workspaceRoot = "", tree = "tools" } = {}) {
  const kind = kinds.KINDS[tree] || kinds.KINDS.tools;
  const asked = typeof value === "string" ? value : "";
  if (!asked || asked.includes("\0") || !path.isAbsolute(asked))
    return fail("That is not a file or folder on this PC.");
  if (isNetworkPath(asked)) return fail("Copy it to this PC first; a network path is not read.");
  let real;
  let stat;
  try {
    real = fs.realpathSync(asked);
    if (isNetworkPath(real)) return fail("Copy it to this PC first; a network path is not read.");
    stat = fs.statSync(real);
  } catch {
    return fail("It is no longer there.");
  }
  if (stat.isFile() && /\.zip$/i.test(real))
    return stat.size > MAX_ZIP_BYTES
      ? fail(`That zip is too large to be a ${kind.noun}.`)
      : { ok: true, path: real, type: "zip" };
  const names = kinds.manifestNames(tree).map((name) => name.toLowerCase());
  if (stat.isFile() && names.includes(path.basename(real).toLowerCase())) {
    const folder = path.dirname(real);
    if (
      !kinds.isSkillText(path.basename(real)) &&
      !kind.entries.some((name) => fs.existsSync(path.join(folder, name)))
    )
      return { ok: true, path: real, type: "file" };
    real = folder;
    stat = fs.statSync(folder);
  }
  if (!stat.isDirectory()) return fail(`Drop a zip, a ${kind.write} or a ${kind.noun}'s folder.`);
  if (path.parse(real).root === real)
    return fail(`Drop the ${kind.noun}'s folder, not a whole drive.`);
  if (workspaceRoot) {
    const down = path.relative(real, path.resolve(workspaceRoot));
    if (down === "" || (!down.startsWith("..") && !path.isAbsolute(down)))
      return fail("That folder holds FRIDAY's own data.");
  }
  const large = folderTooLarge(real, kind.noun);
  return large ? fail(large) : { ok: true, path: real, type: "folder" };
}

/**
 * Imports dropped paths one after another through `install(path, source)`. The answer has the shape of a zip import:
 * every installed tool with its own check, plus what was left out and why, and the tools that have no code yet.
 */
async function importPaths(values, { workspaceRoot, install, tree = "tools" }) {
  const asked = Array.isArray(values) ? values : [];
  if (!asked.length) return fail("Nothing was dropped.", { skipped: [], drafts: [] });
  const installed = [];
  const verification = [];
  const skipped = [];
  const drafts = [];
  const seen = new Set();
  const nameOf = (value) => path.basename(String(value || "")) || "that item";
  for (const value of asked.slice(0, MAX_DROPPED)) {
    const checked = checkDroppedPath(value, { workspaceRoot, tree });
    if (!checked.ok) {
      skipped.push({ file: nameOf(value), reason: checked.error });
      continue;
    }
    if (seen.has(checked.path)) continue;
    seen.add(checked.path);
    let result;
    try {
      result = await install(checked.path, { type: checked.type });
    } catch (error) {
      result = fail(messageOf(error));
    }
    if (Array.isArray(result?.skipped)) skipped.push(...result.skipped);
    if (!result?.ok) {
      skipped.push({
        file: nameOf(value),
        reason: String(result?.error || "It was not imported."),
      });
      continue;
    }
    installed.push(...(result.installed || []));
    verification.push(...(result.verification || []));
    drafts.push(...(result.drafts || []));
  }
  if (asked.length > MAX_DROPPED)
    skipped.push({
      file: `${asked.length - MAX_DROPPED} more`,
      reason: `at most ${MAX_DROPPED} at a time`,
    });
  const base = { installed, verification, skipped, drafts };
  if (!installed.length)
    return {
      ...base,
      ok: false,
      error:
        skipped[0]?.reason ||
        `No ${(kinds.KINDS[tree] || kinds.KINDS.tools).noun} was found in it.`,
    };
  return { ...base, ok: true, enabled: verification.every((row) => row.ok) };
}

/** The branch and folder of a `/tree/<branch>/<folder>` or `/blob/<branch>/<file>` address, or empty strings. */
function placeInRepo(url) {
  const match = /\/(tree|blob)\/([^/?#]+)(?:\/([^?#]*))?/.exec(String(url || ""));
  if (!match) return { ref: "", subfolder: "" };
  let inner = "";
  try {
    inner = decodeURIComponent(match[3] || "").replace(/\/+$/, "");
  } catch {
    inner = "";
  }
  if (match[1] === "blob") inner = inner.split("/").slice(0, -1).join("/");
  return { ref: match[2], subfolder: inner };
}

/** A folder below `base`, or null when it is not there or would leave `base`. */
function folderIn(base, subfolder) {
  if (!subfolder) return base;
  const target = path.resolve(base, subfolder);
  const rel = path.relative(path.resolve(base), target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  try {
    const real = path.relative(fs.realpathSync(base), fs.realpathSync(target));
    if (real.startsWith("..") || path.isAbsolute(real)) return null;
    return fs.statSync(target).isDirectory() ? target : null;
  } catch {
    return null;
  }
}

const MAX_REMOTE_FILES = 200;
const MAX_REMOTE_FOLDERS = 60;
const MAX_REMOTE_FILE_BYTES = 1024 * 1024;

/**
 * A repository folder git cannot reach (a private one), copied through the GitHub connector's own read-only calls:
 * `list(path)` gives `{ ok, entries: [{ name, path, type, size }] }`, `read(path)` gives `{ ok, content }` as text. A file
 * that is not text, is too large, or has a name no Windows disk holds is named in `skipped`, never written broken.
 */
async function stageFromListing({ root, start = "", list, read }) {
  const { isUnsafeSegment } = require("./archive-safe.cjs");
  const dir = path.join(
    root,
    "updates",
    `repo-${require("node:crypto").randomUUID().slice(0, 12)}`,
  );
  const base = start.replace(/^\/+|\/+$/g, "");
  const waiting = [base];
  const skipped = [];
  let folders = 0;
  let files = 0;
  const give = (result) => {
    if (!result.ok) dropStaged(root, dir);
    return result;
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    while (waiting.length) {
      folders += 1;
      if (folders > MAX_REMOTE_FOLDERS)
        return give(
          fail("That repository folder is too large. Give the address of the tool's folder."),
        );
      const listed = await list(waiting.shift());
      if (!listed?.ok) return give(fail(listed?.error || "The repository could not be listed."));
      for (const entry of listed.entries || []) {
        const full = String(entry.path || "");
        const rel = base ? full.slice(base.length).replace(/^\/+/, "") : full;
        const parts = rel.split("/");
        if (
          !rel ||
          parts.some((part) => !part || part === "." || part === ".." || isUnsafeSegment(part))
        ) {
          skipped.push({ file: full, reason: "its name does not work on Windows" });
          continue;
        }
        if (entry.type === "dir") {
          if (!/^(?:\.git|node_modules)$/.test(entry.name)) waiting.push(full);
          continue;
        }
        if (entry.type !== "file") continue;
        files += 1;
        if (files > MAX_REMOTE_FILES)
          return give(
            fail("That repository folder is too large. Give the address of the tool's folder."),
          );
        if (Number(entry.size) > MAX_REMOTE_FILE_BYTES) {
          skipped.push({ file: rel, reason: "it is larger than 1 MB" });
          continue;
        }
        const got = await read(full);
        if (!got?.ok) return give(fail(got?.error || `${rel} could not be read.`));
        const content = String(got.content ?? "");
        if (content.includes("\uFFFD")) {
          skipped.push({ file: rel, reason: "it is not a text file" });
          continue;
        }
        const target = path.join(dir, ...parts);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, "utf8");
      }
    }
    return { ok: true, dir, skipped };
  } catch (error) {
    return give(fail(messageOf(error)));
  }
}

/** Removes a staged copy, only when it really lies below `<workspace>/updates`. */
function dropStaged(root, target) {
  if (!root || !target) return;
  const updates = path.join(path.resolve(root), "updates");
  const rel = path.relative(updates, path.resolve(target));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return;
  // The whole staging folder goes, not only the package folder inside it.
  try {
    fs.rmSync(path.join(updates, rel.split(path.sep)[0]), {
      recursive: true,
      force: true,
      maxRetries: 3,
    });
  } catch {
    /* a file still in use is cleaned with the updates folder later */
  }
}

/**
 * The sources an added item of any kind can be updated from, on injected owners (every reader takes the `tree` it reads
 * for, tools when it is left out):
 *   root()                      the workspace
 *   stageGit(url)               `{ ok, dir | file, branch? }` below <workspace>/updates
 *   stageRemote(url, place)     the same through the GitHub connector, for a repository git cannot reach; may be absent
 *   scan(sourcePath)            `{ ok, contentRoot }`
 *   collect(dir, options, tree), prepare(packs, extra, tree)   the reader and healer of the kind (its *-pack.cjs)
 *   fetchJson(url)              `{ ok, value }`
 *   fileSet(pack, tree), hash(manifest, files, tree)           tool-pack.cjs packFileSet and packHash
 */
function createToolSources({
  root,
  stageGit,
  stageRemote,
  scan,
  collect,
  prepare,
  fetchJson,
  fileSet,
  hash,
}) {
  /** One pack's fingerprint as its source publishes it: the same source gives the same text. */
  const fingerprint = (pack, tree = kinds.treeOf(pack?.tree) || "tools") => {
    const { code: _code, files: _files, source: _source, provenance: _from, ...manifest } = pack;
    return hash(manifest, fileSet(pack, tree).files, tree);
  };
  const slugOf = (value) =>
    String(value || "")
      .split("/")
      .pop();

  /** The tool packs in a folder or zip, with everything that was left out. The scan's own copy is removed again. */
  async function read(sourcePath, { subfolder = "", name = "", tree = "tools" } = {}) {
    const { noun } = kinds.KINDS[tree];
    const scanned = await scan(sourcePath);
    if (!scanned.ok) return scanned;
    try {
      const folder = folderIn(scanned.contentRoot, subfolder);
      if (!folder) return fail(`The folder "${subfolder}" is not in that repository.`);
      // A plain folder is copied under a working name first: a tool in it is called after what the owner chose.
      const working = path.dirname(folder) === path.join(path.resolve(root()), "updates");
      const sourceName =
        name ||
        (working ? path.basename(sourcePath).replace(/\.(?:zip|tgz|tar(?:\.gz)?)$/i, "") : "");
      const collected = collect(folder, { sourceName }, tree);
      const prepared = prepare(collected.packs, collected, tree);
      if (!prepared.ok)
        return {
          ...prepared,
          ...(collected.problem ? { error: collected.problem } : {}),
          skipped: collected.skipped || [],
        };
      return {
        ok: true,
        packs: prepared.packs,
        skipped: [
          ...(collected.skipped || []),
          ...(prepared.refused || []).map((reason) => ({ file: `a ${noun}`, reason })),
        ],
      };
    } finally {
      dropStaged(root(), scanned.contentRoot);
    }
  }

  /** The same for a git or GitHub address: the folder it names, on the branch it names. */
  async function readGit(url, { tree = "tools" } = {}) {
    const place = placeInRepo(url);
    let staged = await stageGit(url);
    let subfolder = place.subfolder;
    if (!staged.ok && typeof stageRemote === "function") {
      const remote = await stageRemote(url, place);
      // The connector copies only the folder that was asked for.
      if (remote?.ok) {
        staged = remote;
        subfolder = "";
      }
    }
    if (!staged.ok) return staged;
    try {
      const repo = String(url)
        .replace(/[?#].*$/, "")
        .replace(/\/(?:tree|blob)\/.*$/, "")
        .replace(/(?:\.git)?\/*$/i, "");
      const found = await read(staged.dir || staged.file, {
        subfolder,
        tree,
        name: subfolder ? "" : place.subfolder.split("/").pop() || repo.split(/[/:]/).pop(),
      });
      return found.ok
        ? {
            ...found,
            skipped: [...(staged.skipped || []), ...found.skipped],
            ref: place.ref || staged.branch || "",
            subfolder: place.subfolder,
          }
        : found;
    } finally {
      dropStaged(root(), staged.dir || staged.file);
    }
  }

  async function readUrl(url, { tree = "tools" } = {}) {
    const { noun } = kinds.KINDS[tree];
    const got = await fetchJson(url);
    if (!got.ok) return got;
    const payload = got.value;
    const list = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.packs)
        ? payload.packs
        : [payload];
    const prepared = prepare(list, {}, tree);
    if (!prepared.ok) return { ok: false, error: prepared.error };
    return {
      ok: true,
      packs: prepared.packs,
      skipped: (prepared.refused || []).map((reason) => ({ file: `a ${noun}`, reason })),
    };
  }

  /** What to remember about a pack's source. Main says it; what the pack says about itself is never read. */
  const sourceOf = (base, pack) => ({ ...base, sha256: fingerprint(pack) });

  /**
   * The version an installed item's source has now: `{ ok, pack, source, changed }`. Without a source that can be read
   * again it says so.
   */
  async function latest(id, source, { version = "" } = {}) {
    const tree = kinds.treeOf(id) || "tools";
    const { noun } = kinds.KINDS[tree];
    if (!source?.url || !["git", "github", "url"].includes(source.type))
      return fail(noSource(noun));
    const found =
      source.type === "url"
        ? await readUrl(source.url, { tree })
        : await readGit(
            source.ref
              ? `${source.url.replace(/\.git$/i, "")}/tree/${source.ref}${
                  source.subfolder ? `/${source.subfolder}` : ""
                }`
              : source.url,
            { tree },
          );
    if (!found.ok) return fail(found.error || "The source could not be read.");
    const wanted = slugOf(id);
    const pack =
      found.packs.find((entry) => slugOf(entry.id || entry.slug || entry.name) === wanted) ||
      (found.packs.length === 1 ? found.packs[0] : null);
    if (!pack) return fail(`Its source no longer has this ${noun}.`);
    if (pack.draft === true) return fail("The version at its source has no code.");
    const next = sourceOf(source, pack);
    return {
      ok: true,
      pack,
      source: next,
      // Without a fingerprint of what was installed only a higher version number says that there is something new.
      changed: source.sha256
        ? next.sha256 !== source.sha256
        : !version || versionGreater(pack.version, version),
      skipped: found.skipped || [],
    };
  }

  return { read, readGit, readUrl, latest, sourceOf, fingerprint };
}

module.exports = {
  MAX_DROPPED,
  MAX_PACK_JSON_BYTES,
  NO_SOURCE,
  checkDroppedPath,
  describeDiff,
  importPaths,
  placeInRepo,
  folderIn,
  stageFromListing,
  dropStaged,
  createToolSources,
};
