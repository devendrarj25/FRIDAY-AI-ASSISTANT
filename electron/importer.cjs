// FRIDAY · workspace importer.
//
// Takes anything the user brings in — a FRIDAY ZIP, a folder, loose files or a
// downloaded GitHub archive — unpacks it into <root>/updates/import-<id>,
// recognises every entry through electron/import-classify.cjs, works out the
// exact destination inside the FRIDAY folder, diffs it against what is already
// there and — only when the user confirms — copies it in after backing up every
// affected folder to <root>/backups/import-<stamp>.
//
// Rules (same as electron/updater.cjs):
//   * nothing is written before a backup exists
//   * unrelated user data is never deleted
//   * every apply returns enough information for a one-click rollback
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { OWNERSHIP, isOwnerData, shippedIdOf } = require("./friday-contract.cjs");
const {
  AREAS,
  HOT_AREAS,
  classify,
  discoverPackages,
  inspectPackage,
  slug,
} = require("./import-classify.cjs");
const documents = require("./document-extract.cjs");
const capabilityVerify = require("./capability-verify.cjs");
const packShape = require("./pack-shape.cjs");
const builtinsSync = require("./builtins-sync.cjs");
const transaction = require("./import-transaction.cjs");

const IGNORED = new Set([
  "node_modules",
  ".git",
  ".venv",
  "release",
  "dist",
  "dist-desktop",
  "__pycache__",
  ".cache",
]);

const STACK_HINTS = [
  ["package.json", "Node"],
  ["requirements.txt", "Python"],
  ["pyproject.toml", "Python"],
  ["electron-builder.yml", "Electron"],
  ["manifest.json", "Manifest"],
  ["vite.config.ts", "Vite"],
  ["tsconfig.json", "TypeScript"],
  ["go.mod", "Go"],
  ["Cargo.toml", "Rust"],
  ["Dockerfile", "Docker"],
];

/**
 * The owner's own data. A source update may add a placeholder that is missing
 * but never replaces a file that is already there.
 */
const USER_DATA_DIRS = new Set(OWNERSHIP.data);
const isUserData = (dest) => USER_DATA_DIRS.has(String(dest).split("/")[0]) || isOwnerData(dest);

/** Files whose change means a source checkout needs its packages refreshed. */
const DEPENDENCY_FILES = [
  [/^package(-lock)?\.json$/, "npm ci"],
  [/^kernel\/requirements[^/]*\.txt$/, "npm run setup:python"],
  [/^kernel\/pyproject\.toml$/, "npm run setup:python"],
];

const uid = () => crypto.randomBytes(5).toString("hex");
const SCAN_LIMIT = 20;
const scanIndexFile = (root) => path.join(root, "updates", "import-scans.json");

function inside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Persist only validated staged scans so Hub/Import actions survive a restart. */
function saveScan(root, scan) {
  if (!root || !scan?.id || !scan?.contentRoot) return false;
  const updates = path.join(root, "updates");
  if (!inside(updates, scan.contentRoot) || !fs.existsSync(scan.contentRoot)) return false;
  const current = loadScans(root);
  const records = [
    { ...scan, workspaceRoot: path.resolve(root), savedAt: Date.now() },
    ...current.filter((item) => item.id !== scan.id),
  ].slice(0, SCAN_LIMIT);
  fs.mkdirSync(updates, { recursive: true });
  const file = scanIndexFile(root);
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(records, null, 2));
  fs.renameSync(temp, file);
  return true;
}

function loadScans(root) {
  if (!root) return [];
  try {
    const records = JSON.parse(fs.readFileSync(scanIndexFile(root), "utf8"));
    if (!Array.isArray(records)) return [];
    const updates = path.join(root, "updates");
    return records
      .filter(
        (scan) =>
          scan?.id &&
          path.resolve(scan.workspaceRoot || "") === path.resolve(root) &&
          inside(updates, scan.contentRoot || "") &&
          fs.existsSync(scan.contentRoot),
      )
      .slice(0, SCAN_LIMIT);
  } catch {
    return [];
  }
}

function walk(dir, base = dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) {
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        /* vanished mid-walk */
      }
      out.push({ path: path.relative(base, full).replace(/\\/g, "/"), size, full });
    }
  }
  return out;
}

/** A .gitignore / .gitattributes pattern as a RegExp on a posix path relative to the tree's top. */
function globRegex(pattern) {
  let text = pattern.replace(/\/+$/, "");
  const anchored = text.includes("/");
  text = text.replace(/^\/+/, "");
  let body = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "*" && text[i + 1] === "*") {
      body += text[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += text[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") body += "[^/]*";
    else if (c === "?") body += "[^/]";
    else body += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`, "i");
}

/** The lines of a text file in the tree, trimmed, without blanks and comments. */
function patternLines(file) {
  try {
    return fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

/**
 * A matcher for a tree's own .gitignore (root file only; `!` re-includes; a trailing `/` matches a folder). The one
 * definition the archive route and a folder source share. `matcher(rel)` reads `rel` as a file, `matcher(rel, true)` as a folder.
 */
function gitignoreMatcher(contentRoot) {
  const rules = patternLines(path.join(contentRoot, ".gitignore")).map((line) => {
    const negate = line.startsWith("!");
    const pattern = negate ? line.slice(1) : line;
    return { negate, dirOnly: pattern.endsWith("/"), re: globRegex(pattern) };
  });
  return (rel, isFolder = false) => {
    const parts = String(rel || "")
      .replace(/\\/g, "/")
      .split("/");
    let ignored = false;
    for (const rule of rules) {
      for (let at = 1; at <= parts.length; at += 1) {
        const isDir = at < parts.length || isFolder;
        if (rule.dirOnly && !isDir) continue;
        if (rule.re.test(parts.slice(0, at).join("/"))) {
          ignored = !rule.negate;
          break;
        }
      }
    }
    return ignored;
  };
}

/**
 * The copy filter for a FOLDER brought in as the source of an update that places source only (layout "repo" with
 * `sourceOnly`, the archive route of npm run update:root, which never places a file there): a used FRIDAY folder or a clone carries
 * the owner's installs and data (App, runtime, model weights, backup, conversations...) and the gitignored settings
 * (config/friday-settings.json and the like). None of it is source, so none of it is copied into the staging folder: no
 * gigabytes staged before any size check, and no owner setting of another folder laid over this one.
 */
function repoFolderFilter(source) {
  const top = unwrap(source);
  const ignored = gitignoreMatcher(top);
  const { isNeverPlaced } = require("./friday-contract.cjs");
  return (from) => {
    if (IGNORED.has(path.basename(from))) return false;
    const rel = path.relative(top, from).replace(/\\/g, "/");
    // The source folder itself, and anything beside the unwrapped top (a __MACOSX folder), follow the old rule.
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return true;
    let folder = false;
    try {
      folder = fs.statSync(from).isDirectory();
    } catch {
      // Unreadable here: judged as a file by name, so a source file is still copied (and its error shown) as before.
      folder = false;
    }
    // A folder is left out only when nothing below it could be placed (models/ keeps its source files; its weights are not).
    if (folder ? isNeverPlaced(rel) && isNeverPlaced(`${rel}/index.md`) : isNeverPlaced(rel))
      return false;
    // A folder is walked even when .gitignore names it, so a `!` line can bring a file of it back; its files are judged one by one.
    return folder || !ignored(rel);
  };
}

/** SHA-1 of a file read in chunks, so a very large file is hashed instead of throwing. */
const hashFile = (file) => {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const hash = crypto.createHash("sha1");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (let got = fs.readSync(fd, buffer, 0, buffer.length, null); got;) {
      hash.update(buffer.subarray(0, got));
      got = fs.readSync(fd, buffer, 0, buffer.length, null);
    }
    return hash.digest("hex");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
};

const run = (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, windowsHide: true, timeout: 300_000 }, (err, stdout, stderr) =>
      resolve({ ok: !err, output: String(stdout || stderr || "") }),
    );
  });

function localTar(archive, args) {
  return require("./load-win-spawn.cjs").loadWinSpawn(__dirname).localTar(archive, args);
}

/**
 * An external tool can answer "done" and leave an empty or half a file (bsdtar on Windows with a method it does not know).
 * A .zip lists the size and checksum of every file, so what was unpacked is held against that list. Null when it fits.
 */
function unlikeItsList(archive, work) {
  const fd = fs.openSync(archive, "r");
  try {
    const { size } = fs.fstatSync(fd);
    const read = (length, at) => {
      const part = Buffer.alloc(length);
      return part.subarray(0, fs.readSync(fd, part, 0, length, at));
    };
    const tail = read(Math.min(size, 66_000), Math.max(0, size - 66_000));
    const end = tail.lastIndexOf("PK\x05\x06", undefined, "latin1");
    if (read(2, 0).toString("latin1") !== "PK" || end < 0 || end + 20 > tail.length) return null;
    const [length, start] = [tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)];
    // The fields of a zip above 4 GB stand elsewhere; the audit alone speaks for it.
    if (start === 0xffffffff || length === 0xffffffff || start + length > size) return null;
    const list = read(length, start);
    const listed = new Map();
    for (let at = 0; at + 46 <= list.length && list.readUInt32LE(at) === 0x02014b50;) {
      const nameEnd = at + 46 + list.readUInt16LE(at + 28);
      const name = list.toString("latin1", at + 46, nameEnd);
      const bytes = list.readUInt32LE(at + 24);
      if (bytes === 0xffffffff) return null;
      // A name listed twice is one file on the disk: the last one.
      if (!/[\\/]$/.test(name)) listed.set(name, `${bytes}:${list.readUInt32LE(at + 16)}`);
      at = nameEnd + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
    }
    const found = [];
    const visit = (folder) => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) visit(full);
        else found.push(`${fs.statSync(full).size}:${crc32Of(full)}`);
      }
    };
    visit(work);
    return [...listed.values()].sort().join() === found.sort().join()
      ? null
      : "what it unpacked is not what the archive lists";
  } finally {
    fs.closeSync(fd);
  }
}

function crc32Of(file) {
  const { crc32 } = require("zlib");
  const fd = fs.openSync(file, "r");
  try {
    const part = Buffer.allocUnsafe(1024 * 1024);
    let sum = 0;
    for (let got = fs.readSync(fd, part); got; got = fs.readSync(fd, part))
      sum = crc32(part.subarray(0, got), sum);
    return sum;
  } finally {
    fs.closeSync(fd);
  }
}

/** Unpacks into `work`, a folder made for this one call: anything in it may be thrown away. */
async function extractInto(archive, work) {
  const attempts = [];
  try {
    require("./archive-safe.cjs").extractArchiveFile(archive, work);
    return { ok: true, via: "archive-safe" };
  } catch (error) {
    const message = String(error.message || error);
    if (
      /unsafe archive entry|expands past|truncated archive|more than \d+ entries|above the cap/i.test(
        message,
      )
    ) {
      return { ok: false, error: message };
    }
    attempts.push(message.slice(0, 300));
  }
  const clean = () => {
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
  };
  // The guarded reader above is tried first because it is the one that proves the limits. These external tools only
  // run when it cannot read the archive (an unusual method or layout), tar.exe (bsdtar) before PowerShell, and what
  // they leave behind is audited (no link, nothing outside the folder, entry and size limits) before it is trusted.
  const audited = (via) => {
    const audit = require("./source-update.cjs").auditTree(work);
    const problem = audit.ok ? unlikeItsList(archive, work) : audit.problem;
    if (!problem) return { ok: true, via };
    clean();
    attempts.push(`${via}: ${problem}`);
    return null;
  };
  // Whatever the guarded reader wrote before it gave up is removed: the external tool starts from an empty folder.
  clean();
  const spec = localTar(archive, ["-xf", archive, "-C", work]);
  const tarRun = await run("tar", spec.args, spec.cwd);
  if (tarRun.ok) {
    const good = audited("tar");
    if (good) return good;
  } else attempts.push(`tar: ${tarRun.output.trim().slice(0, 300)}`);
  if (process.platform === "win32") {
    // Single quotes inside a PowerShell literal string must be doubled, or a
    // file such as "friday's build.zip" aborts the whole import.
    const safeArchive = String(archive).replace(/'/g, "''");
    const safeTarget = String(work).replace(/'/g, "''");
    const ps = await run("powershell", [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `Expand-Archive -LiteralPath '${safeArchive}' -DestinationPath '${safeTarget}' -Force`,
    ]);
    if (ps.ok) {
      const good = audited("Expand-Archive");
      if (good) return good;
    } else attempts.push(`Expand-Archive: ${ps.output.trim().slice(0, 300)}`);
  }
  const unzipRun = await run("unzip", ["-o", archive, "-d", work]);
  if (unzipRun.ok) {
    const good = audited("unzip");
    if (good) return good;
  } else attempts.push(`unzip: ${unzipRun.output.trim().slice(0, 300)}`);
  return { ok: false, error: attempts.filter(Boolean).join(" | ") || "no extractor available" };
}

/**
 * Unpacks an archive into a folder that may already hold the owner's files. Everything is unpacked beside it first, so a
 * failed or half-read archive never touches the folder. A file that is already there stops the whole extract
 * (`{ ok: false, conflicts: [paths] }`) unless `overwrite` is true; nothing else in the folder is ever changed or removed.
 */
async function extractZipDetailed(archive, targetDir, { overwrite = false } = {}) {
  const target = path.resolve(targetDir);
  let work = "";
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    work = fs.mkdtempSync(path.join(path.dirname(target), ".friday-extract-"));
    const unpacked = await extractInto(archive, work);
    if (!unpacked.ok) return unpacked;
    const placed = mergeInto(work, target, overwrite === true);
    return placed.ok ? { ...unpacked, files: placed.files } : placed;
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    if (work) require("./archive-safe.cjs").removeTree(work);
  }
}

const lstatOrNull = (file) => fs.lstatSync(file, { throwIfNoEntry: false }) || null;

/** Moves every file below `from` into `to`. All of it is checked before the first file moves. */
function mergeInto(from, to, overwrite) {
  const folders = [];
  const files = [];
  const conflicts = [];
  const visit = (folder, rel) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      const there = lstatOrNull(path.join(to, name));
      if (entry.isDirectory()) {
        // A link in the owner's folder would lead the files somewhere else.
        if (there && !there.isDirectory()) conflicts.push(name);
        else folders.push(name);
        visit(path.join(folder, entry.name), name);
      } else {
        if (there && (!overwrite || !there.isFile())) conflicts.push(name);
        files.push(name);
      }
    }
  };
  visit(from, "");
  if (conflicts.length)
    return {
      ok: false,
      exists: true,
      conflicts: conflicts.slice(0, 50),
      error: `${conflicts.length === 1 ? `${conflicts[0]} is` : `${conflicts.length} files (${conflicts.slice(0, 3).join(", ")}${conflicts.length > 3 ? ", …" : ""}) are`} already in that folder. Nothing was changed; choose an empty folder or allow replacing them.`,
    };
  const { renameWithRetry } = require("./archive-safe.cjs");
  fs.mkdirSync(to, { recursive: true });
  for (const name of folders) fs.mkdirSync(path.join(to, name), { recursive: true });
  for (const name of files) {
    const moved = renameWithRetry(path.join(from, name), path.join(to, name));
    if (!moved.ok) {
      const code = moved.error?.code || moved.error?.message || moved.error;
      return { ok: false, error: `${name} could not be written: ${code}` };
    }
  }
  return { ok: true, files: files.length };
}

async function extractZip(archive, targetDir) {
  return (await extractZipDetailed(archive, targetDir)).ok;
}

/** The files and sizes in a .zip, .tar, .tar.gz or .tgz: `{ ok, entries: [{ name, bytes }] }`. */
function listArchive(file) {
  let work = "";
  try {
    const head = Buffer.alloc(4);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, head, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (head[0] === 0x50 && head[1] === 0x4b) {
      const files = documents.unzip(fs.readFileSync(file));
      const entries = [...files.keys()]
        .filter((name) => !name.endsWith("/"))
        .map((name) => ({ name, bytes: files.get(name).length }));
      return { ok: true, entries };
    }
    // A tar is read by the guarded reader, with its limits, into a folder that is gone when this returns.
    work = fs.mkdtempSync(path.join(require("os").tmpdir(), "friday-list-"));
    require("./archive-safe.cjs").extractArchiveFile(file, work);
    const entries = [];
    const visit = (folder, rel) => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
        const name = rel ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) visit(full, name);
        else entries.push({ name, bytes: fs.statSync(full).size });
      }
    };
    visit(work, "");
    return { ok: true, entries };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    if (work) require("./archive-safe.cjs").removeTree(work);
  }
}

const ZIP_MAX = 0xffffffff;
const DOS_DATE = ((2020 - 1980) << 9) | (1 << 5) | 1;

/** Writes files (`[{ name, full }]`) as a plain ZIP, one at a time, so a large folder never sits in memory. */
async function writeZip(files, dest) {
  const zlib = require("zlib");
  if (files.length > 0xffff - 1)
    throw new Error("a .zip holds at most 65,534 files; use .tar.gz for this folder");
  const handle = await fs.promises.open(dest, "wx");
  try {
    const central = [];
    let offset = 0;
    const put = async (data) => {
      await handle.write(data);
      offset += data.length;
      if (offset > ZIP_MAX)
        throw new Error("a .zip holds at most 4 GB; use .tar.gz for this folder");
    };
    for (const file of files) {
      if ((await fs.promises.stat(file.full)).size > 1024 * 1024 * 1024)
        throw new Error(`${file.name} is larger than 1 GB; use .tar.gz for this folder`);
      const data = await fs.promises.readFile(file.full);
      const packed = data.length
        ? await new Promise((resolve, reject) =>
            zlib.deflateRaw(data, (error, out) => (error ? reject(error) : resolve(out))),
          )
        : data;
      // Kept as it is when packing does not help, or helps so much that a careful reader would call it a zip bomb.
      const deflate = packed.length < data.length && data.length / packed.length < 70;
      const body = deflate ? packed : data;
      const name = Buffer.from(file.name, "utf8");
      const facts = Buffer.alloc(26);
      facts.writeUInt16LE(20, 0);
      facts.writeUInt16LE(0x0800, 2); // names are UTF-8
      facts.writeUInt16LE(deflate ? 8 : 0, 4);
      facts.writeUInt16LE(DOS_DATE, 8);
      facts.writeUInt32LE(zlib.crc32(data) >>> 0, 10);
      facts.writeUInt32LE(body.length, 14);
      facts.writeUInt32LE(data.length, 18);
      facts.writeUInt16LE(name.length, 22);
      const at = Buffer.alloc(4);
      at.writeUInt32LE(offset, 0);
      central.push(
        Buffer.concat([
          Buffer.from("PK\x01\x02\x14\x00", "latin1"),
          facts,
          Buffer.alloc(10),
          at,
          name,
        ]),
      );
      await put(Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), facts, name]));
      await put(body);
    }
    const start = offset;
    const directory = Buffer.concat(central);
    await put(directory);
    const end = Buffer.alloc(22);
    end.write("PK\x05\x06", 0, "latin1");
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(start, 16);
    await handle.write(end);
  } finally {
    await handle.close();
  }
}

/** The files to pack: the source itself, or all below it under its own name. Links are left out. */
function archiveFiles(source, skip) {
  const top = path.basename(source);
  if (fs.statSync(source).isFile()) return [{ name: top, full: source }];
  const files = [];
  const visit = (folder, rel) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(full, `${rel}/${entry.name}`);
      else if (entry.isFile() && !skip.has(path.resolve(full)))
        files.push({ name: `${rel}/${entry.name}`, full });
    }
  };
  visit(source, top);
  return files;
}

/**
 * Pack a file or folder. The name decides the format: .zip is a real ZIP (written here), .tar, .tar.gz and .tgz go to tar.
 * An archive that is already there is refused (`exists: true`) unless `overwrite` is true, and is replaced only by a
 * finished one.
 */
async function createArchive(source, dest, { overwrite = false } = {}) {
  const from = String(source || "");
  const to = String(dest || "");
  if (!from || !fs.existsSync(from))
    return { ok: false, error: "Nothing to archive — path not found." };
  if (!to) return { ok: false, error: "An archive destination is required." };
  const zip = /\.zip$/i.test(to);
  if (!zip && !/\.(?:tar|tar\.gz|tgz)$/i.test(to))
    return { ok: false, error: "Name the archive .zip, .tar.gz, .tgz or .tar." };
  if (fs.existsSync(to) && (overwrite !== true || !fs.statSync(to).isFile()))
    return {
      ok: false,
      exists: true,
      error: `${path.basename(to)} already exists. Nothing was changed; choose another name or allow replacing it.`,
    };
  const part = path.join(
    path.dirname(to),
    `.friday-${crypto.randomBytes(6).toString("hex")}${/\.t(?:ar\.)?gz$/i.test(to) ? ".tar.gz" : path.extname(to)}`,
  );
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (zip) {
      await writeZip(archiveFiles(from, new Set([path.resolve(to), path.resolve(part)])), part);
    } else {
      const name = path.basename(from);
      // A name that starts with "-" would be read as an option: "./-name" is the same entry to both GNU tar and bsdtar.
      const entry = name.startsWith("-") ? `./${name}` : name;
      const flags = /\.tar$/i.test(to) ? "-cf" : "-czf";
      const spec = localTar(part, [flags, part, "-C", path.dirname(from), entry]);
      const tarRun = await run("tar", spec.args, spec.cwd);
      if (!tarRun.ok)
        return {
          ok: false,
          error: `tar: ${String(tarRun.output || "")
            .trim()
            .slice(0, 300)}`,
        };
    }
    const moved = require("./archive-safe.cjs").renameWithRetry(part, to);
    if (!moved.ok) throw moved.error;
    return { ok: true, via: zip ? "zip" : "tar", file: to };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    fs.rmSync(part, { force: true });
  }
}

/** A package may wrap everything in a single top-level folder. */
function unwrap(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name !== "__MACOSX");
  return entries.length === 1 && entries[0].isDirectory() ? path.join(dir, entries[0].name) : dir;
}

/** Extract archives found inside an import, one level deep. */
async function expandNested(contentRoot) {
  const nested = walk(contentRoot).filter((f) => /\.(zip|tgz|tar|tar\.gz)$/i.test(f.path));
  for (const file of nested.slice(0, 8)) {
    const target = path.join(
      path.dirname(file.full),
      path.basename(file.full).replace(/\.[^.]+$/, ""),
    );
    if (fs.existsSync(target)) continue;
    if (await extractZip(file.full, target)) {
      try {
        fs.rmSync(file.full, { force: true });
      } catch {
        /* keep the archive if it is locked */
      }
    }
  }
}

/** Persist raw bytes coming from the renderer into <root>/updates. */
function stageBytes({ root, name, bytes }) {
  if (!root) throw new Error("No FRIDAY workspace is selected.");
  const dir = path.join(root, "updates");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${(name || "import.zip").replace(/[^\w.-]+/g, "_")}`);
  fs.writeFileSync(file, Buffer.from(bytes));
  return { ok: true, file, bytes: Buffer.from(bytes).length };
}

/**
 * Stage one file of a multi-file / folder upload into a staging directory.
 * `id` groups the files of a single upload; the caller reuses it per file.
 */
function stageFile({ root, id, relative, bytes }) {
  if (!root) throw new Error("No FRIDAY workspace is selected.");
  const safeId = String(id || uid()).replace(/[^\w-]+/g, "");
  const stageDir = path.join(root, "updates", `stage-${safeId}`);
  const rel = String(relative || "file")
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
  const target = path.join(stageDir, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.from(bytes));
  return { ok: true, id: safeId, dir: stageDir, file: target };
}

/** Download a remote archive or file (GitHub codeload, release asset, …) to updates/. */
async function downloadArchive({
  root,
  url,
  name,
  token,
  onProgress = () => {},
  signal,
  downloader,
  estimatedBytes = 0,
  id = "",
  alternates = [],
  expectedCommit = "",
}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  try {
    const dir = path.join(root, "updates");
    fs.mkdirSync(dir, { recursive: true });
    const resilient = require("./resilient-download.cjs");
    // A source archive has no announced length and GitHub cannot resume it, so a
    // dropped connection starts it again; the archive is checked for its end.
    const got = await (downloader || resilient.downloadToFile)({
      url,
      token: token || "",
      alternates,
      // One part file per download, so two downloads (or two windows) never write the same file.
      part: path.join(dir, `.download-${String(id || uid()).replace(/[^\w-]+/g, "")}.part`),
      estimatedBytes,
      dest: (response) =>
        path.join(dir, `${Date.now()}-${filenameFromDownload(url, name, response)}`),
      resume: false,
      signal,
      onProgress,
      phase: "Downloading from GitHub",
      headers: { accept: "*/*" },
      validate: async (file) =>
        resilient.archiveProblem(file) || resilient.archiveCommitProblem(file, expectedCommit),
    });
    if (!got.ok)
      return {
        ok: false,
        error: got.error || "The download failed.",
        ...(got.status ? { status: got.status } : {}),
        ...(got.cancelled ? { cancelled: true } : {}),
      };
    return {
      ok: true,
      file: got.file,
      bytes: got.bytes,
      attempts: got.attempts,
      ...(got.source ? { source: got.source } : {}),
    };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}

function filenameFromDownload(url, name, response) {
  const disposition = String(response?.headers?.get?.("content-disposition") || "");
  const quoted = disposition.match(/filename\*?=(?:UTF-8''|"?)([^";]+)/i);
  const fromHeader = quoted ? decodeURIComponent(quoted[1]).trim() : "";
  let fromUrl = "";
  try {
    fromUrl = path.basename(new URL(url).pathname);
  } catch {
    fromUrl = "";
  }
  const raw = fromHeader || fromUrl || String(name || "download");
  const safe = raw.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "") || "download";
  if (/\.[a-z0-9]{1,8}$/i.test(safe)) return safe.slice(0, 160);
  return `${safe.slice(0, 140)}.bin`;
}

/**
 * Unpack + recognise + diff. Nothing in the workspace is touched here. With `layout: "repo"` and `sourceOnly`, a folder
 * source is staged without the owner's installs, data and gitignored files (repoFolderFilter).
 * Returns { ok, id, staging, mode, files:[{path,dest,state,area,reason}], areas, summary }.
 */
async function scanImport({
  root,
  source,
  onProgress = () => {},
  layout = "",
  sourceOnly = false,
}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  if (!source || !fs.existsSync(source)) {
    return { ok: false, error: "The selected import could not be found." };
  }

  const id = uid();
  const staging = path.join(root, "updates", `import-${id}`);
  onProgress({ id, phase: "Extracting" });

  let contentRoot = source;
  const isFile = fs.statSync(source).isFile();
  if (isFile && /\.(zip|tgz|tar|tar\.gz)$/i.test(source)) {
    const extracted = await extractZipDetailed(source, staging);
    if (!extracted.ok) {
      fs.rmSync(staging, { recursive: true, force: true });
      return { ok: false, error: `The archive could not be extracted — ${extracted.error}` };
    }
    contentRoot = unwrap(staging);
  } else if (isFile) {
    // A single loose file — stage it on its own so the pipeline is identical.

    fs.mkdirSync(staging, { recursive: true });
    fs.copyFileSync(source, path.join(staging, path.basename(source)));
    contentRoot = staging;
  } else {
    fs.mkdirSync(staging, { recursive: true });
    fs.cpSync(source, staging, {
      recursive: true,
      filter:
        layout === "repo" && sourceOnly
          ? repoFolderFilter(source)
          : (p) => !IGNORED.has(path.basename(p)),
    });
    contentRoot = unwrap(staging);
  }

  onProgress({ id, phase: "Recognising" });
  // A repository source archive keeps its files as they are: a .zip inside it is a tracked file, never unpacked.
  if (layout !== "repo") await expandNested(contentRoot);
  const info = {
    ...inspectPackage(contentRoot, path.basename(source)),
    ...(layout ? { layout } : {}),
  };

  onProgress({ id, phase: "Scanning" });
  const found = walk(contentRoot);
  if (!found.length) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { ok: false, error: "The import contains no readable files." };
  }

  const areas = new Map();
  const destinations = new Map();
  const stack = new Set();
  let added = 0;
  let changed = 0;
  let identical = 0;

  for (const file of found) {
    const verdict = classify(file.path, { ...info, full: file.full });
    const current = path.join(root, verdict.dest);
    let state = "added";
    if (fs.existsSync(current)) {
      state = hashFile(current) === hashFile(file.full) ? "same" : "changed";
    }
    if (state === "added") added += 1;
    else if (state === "changed") changed += 1;
    else identical += 1;
    file.state = state;
    file.area = verdict.area;
    file.dest = verdict.dest;
    file.reason = verdict.reason;
    file.hot = verdict.hot;
    file.extract = Boolean(verdict.extract);
    file.needsApproval = Boolean(verdict.needsApproval);

    const bucket = areas.get(verdict.area) || {
      area: verdict.area,
      hot: verdict.hot,
      files: 0,
      added: 0,
      changed: 0,
      bytes: 0,
      reason: verdict.reason,
    };
    bucket.files += 1;
    bucket.bytes += file.size;
    if (state === "added") bucket.added += 1;
    if (state === "changed") bucket.changed += 1;
    areas.set(verdict.area, bucket);

    const home = verdict.dest.split("/").slice(0, 2).join("/");
    destinations.set(home, (destinations.get(home) || 0) + 1);

    const name = file.path.split("/").pop() || "";
    for (const [hint, label] of STACK_HINTS) if (name === hint) stack.add(label);
  }

  let version = null;
  try {
    version =
      JSON.parse(fs.readFileSync(path.join(contentRoot, "package.json"), "utf8")).version || null;
  } catch {
    /* not a FRIDAY source package — still importable */
  }

  return {
    ok: true,
    id,
    staging,
    contentRoot,
    mode: info.mode,
    ...(layout ? { layout } : {}),
    label: info.label,
    packageName: info.packageName,
    ...(info.manifestKind ? { manifestKind: info.manifestKind } : {}),
    ...(info.manifestName ? { manifestName: info.manifestName } : {}),
    version,
    stack: [...stack],
    areas: [...areas.values()].sort((a, b) => b.files - a.files),
    destinations: [...destinations.entries()]
      .map(([dir, files]) => ({ dir, files }))
      .sort((a, b) => b.files - a.files),
    files: found.slice(0, 500).map((f) => ({
      path: f.path,
      dest: f.dest,
      size: f.size,
      state: f.state,
      area: f.area,
      reason: f.reason,
      extract: Boolean(f.extract),
      needsApproval: Boolean(f.needsApproval),
    })),
    summary: {
      total: found.length,
      added,
      changed,
      identical,
      bytes: found.reduce((n, f) => n + f.size, 0),
      restartRequired: [...areas.values()].some((a) => !a.hot && (a.added || a.changed)),
    },
  };
}

/** Canonical folders FRIDAY keeps in place so the tree stays organised. */
const CANONICAL = [
  "agents/custom",
  "backups",
  "brain-data/knowledge",
  "config",
  "database/backups",
  "memory/permanent",
  "memory/semantic",
  "models/local",
  "models/manifests",
  "modules/custom",
  "plugins/installed",
  "resources/assets",
  "resources/fonts",
  "resources/icons",
  "resources/sounds",
  "skills/custom",
  "tools/custom",
  "updates/unsorted",
  "voices",
  "memory/imports/chats",
  "config/connector-imports",
  "workflows/saved",
  "workspace/projects",
];

function ensureLayout(root) {
  for (const dir of CANONICAL) fs.mkdirSync(path.join(root, dir), { recursive: true });
}

/** Provenance a manifest carries once Update content placed it. */
const RELEASE_CONTENT = "release-content";
/** The content hash written next to the mark: the item as it was when the mark was written. */
const MARK_HASH = "releaseSha256";
const ALREADY_IN_RELEASE = "already in this release";
const OWNER_PROVENANCE = new Set(["user", "import", "marketplace", "forge"]);
/** Why Update content kept a workspace item instead of replacing it. */
const KEPT_REASON = {
  unmarked: "unmarked copy",
  owner: "your own item",
  edited: "edited since it landed",
  legacy: "unmarked or legacy mark",
  file: "your own file",
};

/**
 * The record of what this installer ships (resources/builtins.json), or null
 * when this is not a packaged install or the file is missing or foreign. Null
 * keeps every import exactly as it was before the record existed.
 */
function readBuiltinsManifest(resourcesDir = process.resourcesPath) {
  if (!resourcesDir) return null;
  try {
    const data = JSON.parse(fs.readFileSync(path.join(resourcesDir, "builtins.json"), "utf8"));
    const ok = data && data.schema === 1 && data.trees && typeof data.trees === "object";
    return ok ? data : null;
  } catch {
    return null;
  }
}

const parseVersion = (value) => {
  const match = /^v?(\d+(?:\.\d+){0,3})/.exec(String(value ?? "").trim());
  return match ? match[1].split(".").map(Number) : null;
};

/**
 * `incoming` is strictly newer than `shipped`. The dotted-number comparison is
 * the one capabilities.cjs versionGreater uses (a parity test pins it); the one
 * deliberate difference is that an unreadable shipped version counts as older.
 */
function versionNewer(incoming, shipped) {
  const left = parseVersion(incoming);
  if (!left) return false;
  const right = parseVersion(shipped);
  if (!right) return true;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

/** Both versions read as dotted numbers and neither is newer. */
const sameVersion = (a, b) =>
  Boolean(parseVersion(a) && parseVersion(b)) && !versionNewer(a, b) && !versionNewer(b, a);

/** A manifest as the owner's editor may have saved it: a UTF-8 byte order mark is not content. */
const readJsonFile = (file) => {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return data && typeof data === "object" && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
};

/**
 * Same bytes, or the same manifest apart from the provenance mark (and its
 * content hash) Update content wrote, so applying one release twice changes
 * nothing the second time.
 */
function sameFile(current, incoming) {
  if (hashFile(current) === hashFile(incoming)) return true;
  if (!current.endsWith(".json") || !incoming.endsWith(".json")) return false;
  const mine = readJsonFile(current);
  const theirs = readJsonFile(incoming);
  if (!mine || !theirs || mine.provenance !== RELEASE_CONTENT) return false;
  for (const data of [mine, theirs]) {
    delete data.provenance;
    delete data[MARK_HASH];
  }
  return JSON.stringify(mine) === JSON.stringify(theirs);
}

/** A real digest; the all-zero digest is the "no content recorded" placeholder. */
const realDigest = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value) && !/^0+$/.test(value);

/**
 * The content hash of a landed item: the ONE recipe of builtins-sync.cjs itemHash (sorted
 * "relpath\0filehash\n" lines, one ignore list, chunked reads), with the manifest taken from
 * `manifestText` instead of the disk: the stored hash cannot contain itself, so it is the hash
 * of the item as it was before the hash field was written.
 */
const landedHash = (target, manifestFile, manifestText) =>
  builtinsSync.itemHash(target, {
    override: manifestFile ? { file: manifestFile, text: manifestText } : null,
  });

const markText = (data) => `${JSON.stringify(data, null, 2)}\n`;
/** The manifest as it stood when the mark was written (no hash field yet). */
const withoutMarkHash = (data) => {
  const { [MARK_HASH]: _hash, ...rest } = data;
  return rest;
};

const isEmptyDir = (dir) => {
  try {
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
};

/**
 * Whose is the workspace copy of an item? Returns null when Update content may
 * replace it (nothing there, an empty folder, a release-content copy that is
 * unchanged since it landed, or an unmarked copy that is byte-for-byte the
 * shipped built-in), otherwise why it is kept, with the manifest it read.
 * Fails closed: a copy with no readable release-content mark, or with a mark that carries no
 * content hash, is the owner's.
 */
function workspaceVerdict({ workspaceDir, names, built }) {
  let stat;
  try {
    stat = fs.statSync(workspaceDir);
  } catch {
    return null;
  }
  if (stat.isDirectory() && isEmptyDir(workspaceDir)) return null;
  const manifestFile = stat.isFile()
    ? workspaceDir
    : names.map((name) => path.join(workspaceDir, name)).find((file) => fs.existsSync(file));
  const mine = manifestFile ? readJsonFile(manifestFile) : null;
  const marked = Boolean(mine && mine.provenance === RELEASE_CONTENT);
  if (marked && MARK_HASH in mine) {
    let current = null;
    try {
      current = landedHash(workspaceDir, manifestFile, markText(withoutMarkHash(mine)));
    } catch {
      /* unreadable item: kept */
    }
    return current !== null && current === mine[MARK_HASH]
      ? null
      : { mine, reason: KEPT_REASON.edited };
  }
  // No hash to check (no mark, or a mark from before the hash existed): the owner's, unless the
  // bytes are the shipped built-in (a marked copy is compared with and without its mark).
  if (built && realDigest(built.sha256)) {
    try {
      if (builtinsSync.itemHash(workspaceDir) === built.sha256) return null;
      if (marked) {
        const { provenance: _mark, ...bare } = withoutMarkHash(mine);
        const text = markText(bare);
        if (landedHash(workspaceDir, manifestFile, text) === built.sha256) return null;
      }
    } catch {
      /* unreadable item: kept */
    }
  }
  return {
    mine,
    reason: marked
      ? KEPT_REASON.legacy
      : OWNER_PROVENANCE.has(mine?.provenance)
        ? KEPT_REASON.owner
        : KEPT_REASON.unmarked,
  };
}

/** Is this staged item already part of the installer, by version and (when recorded) content? */
function alreadyShipped(item, built) {
  if (versionNewer(item.version, built.version)) return false;
  if (!realDigest(built.sha256) || !sameVersion(item.version, built.version)) return true;
  try {
    return builtinsSync.itemHash(item.path) === built.sha256;
  } catch {
    return true;
  }
}

/**
 * Decide, item by item, what a release's content merge may place.
 *   * the installer already ships the item (older, or the same version with
 *     the same content): skipped, reported as "already in this release";
 *   * a workspace item without a readable release-content mark, or one the
 *     owner edited after it landed: never replaced (see workspaceVerdict);
 *   * everything else lands and gets the release-content mark and its hash.
 * Nothing here deletes a file.
 */
function planContentUpdate({ root, contentRoot, files, builtins }) {
  const capabilities = require("./capabilities.cjs");
  const shipped = new Map();
  for (const list of Object.values(builtins.trees || {})) {
    for (const item of Array.isArray(list) ? list : []) {
      if (item && typeof item.id === "string") shipped.set(item.id.toLowerCase(), item);
    }
  }
  // Items by relative path: a file belongs to the longest folder that holds it,
  // or to the flat manifest file that is the item itself.
  const byRel = new Map();
  for (const item of capabilities.scanRoot(contentRoot, "app", [contentRoot])) {
    const rel = path.relative(contentRoot, item.path).replace(/\\/g, "/");
    if (!byRel.has(rel)) byRel.set(rel, { item, rel });
  }
  const finderFor = (items) => (filePath) => {
    const exact = items.get(filePath);
    if (exact) return exact;
    for (let cut = filePath.lastIndexOf("/"); cut > 0; cut = filePath.lastIndexOf("/", cut - 1)) {
      const hit = items.get(filePath.slice(0, cut));
      if (hit) return hit;
    }
    return null;
  };
  const findItem = finderFor(byRel);
  // The same lookup from the WORKSPACE side, scanned once and only when a file needs it: a
  // repo file with no item of its own (a manifest that is damaged, a BOM the scan cannot read, a
  // folder no tree names) is still judged by the owner's item it would land in.
  let workspaceFinder = null;
  const findWorkspaceItem = (dest) => {
    if (!workspaceFinder) {
      const items = new Map();
      for (const item of capabilities.scanRoot(root, "workspace", [root])) {
        const rel = path.relative(root, item.path).replace(/\\/g, "/");
        if (!items.has(rel)) items.set(rel, { item, rel });
      }
      workspaceFinder = finderFor(items);
    }
    return workspaceFinder(dest);
  };
  const landingTargets = new Set();
  const addLanding = (target, manifestFile) => {
    if (landingTargets.has(target)) return;
    landingTargets.add(target);
    landing.push({ target, manifestFile });
  };

  const decided = new Map();
  const alreadyInRelease = [];
  const keptYours = [];
  const landing = [];
  const kept = [];
  const yours = (id, tree, incomingVersion, owned) =>
    keptYours.push({
      id,
      tree,
      version: owned.mine?.version == null ? null : String(owned.mine.version),
      incomingVersion,
      provenance: OWNER_PROVENANCE.has(owned.mine?.provenance) ? owned.mine.provenance : "user",
      reason: owned.reason,
    });
  for (const file of files) {
    const hit = findItem(file.path);
    if (!hit) {
      // No item of its own in the release.
      const dest = file.dest;
      const under = findWorkspaceItem(dest);
      if (under) {
        const key = `workspace:${under.rel}`;
        if (!decided.has(key)) {
          const workspaceDir = path.join(root, ...under.rel.split("/"));
          const built = shipped.get(String(under.item.id).toLowerCase());
          const names = capabilities.TREES[under.item.tree]?.names || [];
          const owned = inside(root, workspaceDir)
            ? workspaceVerdict({ workspaceDir, names, built })
            : { mine: null, reason: KEPT_REASON.unmarked };
          if (owned) {
            yours(under.item.id, under.item.tree, null, owned);
            decided.set(key, "yours");
          } else {
            const flat =
              under.item.manifestFile &&
              path.resolve(under.item.manifestFile) === path.resolve(under.item.path);
            addLanding(workspaceDir, flat ? workspaceDir : under.item.manifestFile || null);
            decided.set(key, "land");
          }
        }
        if (decided.get(key) === "land") kept.push(file);
      } else if (fs.existsSync(path.join(root, dest))) {
        // A different file is already there and nothing says it is release content.
        yours(dest, dest.split("/")[0], null, { mine: null, reason: KEPT_REASON.file });
      } else {
        kept.push(file);
      }
      continue;
    }
    if (!decided.has(hit.rel)) {
      const { item, rel } = hit;
      const same = shipped.get(String(item.id).toLowerCase());
      // An older release has it in the owner's folder; the installer ships it in `core`, and nothing of hers lands there.
      const moved = same ? null : shipped.get(shippedIdOf(String(item.id).toLowerCase()));
      const built = same || moved;
      const names = capabilities.TREES[item.tree]?.names || [];
      const workspaceDir = path.join(root, ...rel.split("/"));
      let verdict = "land";
      if (moved || (built && alreadyShipped(item, built))) {
        verdict = "shipped";
        alreadyInRelease.push({
          id: item.id,
          tree: item.tree,
          version: item.version,
          builtinVersion: built.version ?? null,
          reason: ALREADY_IN_RELEASE,
        });
      } else if (inside(root, workspaceDir)) {
        const owned = workspaceVerdict({ workspaceDir, names, built });
        if (owned) {
          verdict = "yours";
          yours(item.id, item.tree, item.version, owned);
        }
      }
      if (verdict === "land") {
        const flat =
          item.manifestFile && path.resolve(item.manifestFile) === path.resolve(item.path);
        addLanding(
          workspaceDir,
          flat
            ? workspaceDir
            : item.manifestFile
              ? path.join(workspaceDir, path.basename(item.manifestFile))
              : null,
        );
      }
      decided.set(hit.rel, verdict);
    }
    if (decided.get(hit.rel) === "land") kept.push(file);
  }
  return { files: kept, alreadyInRelease, keptYours, landing };
}

/**
 * An imported manifest never carries the release-content mark in: only this module writes it,
 * and only for what Update content itself places (markReleaseContent runs after the copy).
 * A copied `.json` that claims it is rewritten as an import, hash and all.
 */
function scrubForgedMark(file) {
  try {
    if (fs.statSync(file).size > 2 * 1024 * 1024) return;
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.includes(RELEASE_CONTENT)) return;
    const data = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!data || typeof data !== "object" || Array.isArray(data)) return;
    if (data.provenance !== RELEASE_CONTENT) return;
    fs.writeFileSync(file, markText({ ...withoutMarkHash(data), provenance: "import" }));
  } catch {
    /* not a readable manifest: nothing to scrub */
  }
}

/**
 * Mark a placed item as content that came with a release (never the owner's
 * own work), with the hash of the item as placed: an item the owner edits
 * afterwards no longer matches it and is the owner's from then on.
 */
function markReleaseContent({ target, manifestFile }) {
  if (!manifestFile) return;
  const data = readJsonFile(manifestFile);
  if (!data) return;
  const base = { ...withoutMarkHash(data), provenance: RELEASE_CONTENT };
  // An item that cannot be hashed (a locked file) is marked without a hash: it reads as the
  // owner's until a release ships its exact bytes, so one odd file never fails Update content.
  let hash = null;
  try {
    hash = landedHash(target, manifestFile, markText(base));
  } catch {
    /* marked without a hash */
  }
  const temp = `${manifestFile}.tmp`;
  fs.writeFileSync(temp, markText(hash ? { ...base, [MARK_HASH]: hash } : base));
  fs.renameSync(temp, manifestFile);
}

/** The capability id of a placed item (`<tree>/<segment>/<name>`, or a flat manifest), or "" for anything else. */
function placedId(root, target) {
  const id = path
    .relative(root, target)
    .replace(/\\/g, "/")
    .replace(/\.json$/i, "");
  return !id.startsWith("..") && require("./capability-kinds.cjs").treeOf(id) ? id : "";
}

/** Did a staged scan come from FRIDAY's own repository, with nothing in it changed since? */
function isOfficialContent(scan) {
  const official = require("./github-sync.cjs").officialRepo().toLowerCase();
  return Boolean(official) && String(scan.repo || "").toLowerCase() === official && !scan.edited;
}

/**
 * What a release placed may run as it was placed: FRIDAY's own trust record (never the pack) names its exact bytes. A file
 * changed by hand afterwards waits for a test like any other.
 */
function trustReleaseContent(root, items) {
  const trust = require("./capability-trust.cjs");
  const { loadPack } = require("./tool-lifecycle.cjs");
  const { treeOf } = require("./capability-kinds.cjs");
  const rows = items
    .map(({ target }) => ({ id: placedId(root, target), target }))
    .filter((row) => row.id)
    .map(({ id, target }) => [id, loadPack(target, treeOf(id), id)])
    .filter(([, pack]) => pack.ok);
  if (!rows.length) return;
  trust.edit(root, (known) => {
    for (const [id, pack] of rows)
      known[id] = { status: "release", sha256: pack.sha256, risk: pack.derived, at: Date.now() };
  });
}

/**
 * The capability ids an import placed that FRIDAY has not checked in the form they have now: they stay off, and the caller
 * tests them the way an import on their own page does.
 */
function waitingCapabilities(root, dests) {
  const kinds = require("./capability-kinds.cjs");
  const { diskState, addedDir } = require("./tool-lifecycle.cjs");
  const ids = new Set(dests.map((dest) => String(dest).split("/").slice(0, 3).join("/")));
  return [...ids].filter((id) => {
    if (!kinds.isPackId(id) || id.split("/").length !== 3) return false;
    const dir = addedDir({ workspaceRoot: root }, id);
    if (!dir || !kinds.manifestIn(dir, kinds.treeOf(id)).manifest) return false;
    return Boolean(diskState(dir, { id, workspaceRoot: root }).problem);
  });
}

/** The trust rows of the items a content merge is about to place, kept with its backup so a rollback gives them back. */
function trustBefore(root, items) {
  const { trustOf } = require("./capability-trust.cjs");
  const out = {};
  for (const { target } of items) {
    const id = placedId(root, target);
    if (id) out[id] = trustOf(root, id);
  }
  return out;
}

/**
 * Copy a scanned import into the workspace after backing up every top-level
 * folder it touches. Returns { ok, backup, applied, restartRequired, areas }.
 */
/** The waits for a file of the program itself that another program holds (about 8 seconds in all). */
const SOURCE_FILE_WAITS_MS = [100, 250, 500, 1000, 2000, 4000];
const HELD_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

async function applyImport({
  root,
  scan,
  onProgress = () => {},
  keepBackup = true,
  areas = null,
  builtins,
  resourcesPath,
  keep = null,
  onBackup = null,
  fileIo = {},
}) {
  if (!root) return { ok: false, error: "No FRIDAY workspace is selected." };
  const contentRoot = scan?.contentRoot;
  if (!contentRoot || !fs.existsSync(contentRoot)) {
    return { ok: false, error: "This import is no longer staged — scan it again." };
  }

  ensureLayout(root);
  const info = placementInfo(scan, contentRoot);

  const allowed = Array.isArray(areas) && areas.length ? new Set(areas.map(String)) : null;
  let preserved = 0;
  // A release's content merge into an installed app: what the installer already
  // ships is not copied again (see planContentUpdate). Outside a packaged
  // install there is no built-ins record and nothing here applies.
  const shipped =
    scan.githubRef && scan.layout === "repo"
      ? builtins !== undefined
        ? builtins
        : readBuiltinsManifest(resourcesPath)
      : null;
  let plan = null;
  const candidates = walk(contentRoot)
    .map((file) => {
      const verdict = classify(file.path, { ...info, full: file.full });
      return {
        ...file,
        dest: verdict.dest,
        area: verdict.area,
        hot: verdict.hot,
        extract: Boolean(verdict.extract),
      };
    })
    .filter((f) => (allowed ? allowed.has(f.area) : true))
    .filter((f) => {
      const current = path.join(root, f.dest);
      return (
        !fs.existsSync(current) ||
        !(shipped ? sameFile(current, f.full) : hashFile(current) === hashFile(f.full))
      );
    });
  if (shipped) {
    plan = planContentUpdate({ root, contentRoot, files: candidates, builtins: shipped });
  }
  const contentReport = {
    alreadyInRelease: plan ? plan.alreadyInRelease : [],
    keptYours: plan ? plan.keptYours : [],
  };
  const files = (plan ? plan.files : candidates).filter((f) => {
    // The owner's local files (.env, config/*.local.*) are never replaced, whatever the archive holds.
    if (typeof keep === "function" && keep(f.dest)) {
      preserved += 1;
      return false;
    }
    // A GitHub source update never replaces the owner's own data.
    if (
      (scan.githubRef || scan.layout === "repo") &&
      isUserData(f.dest) &&
      fs.existsSync(path.join(root, f.dest))
    ) {
      preserved += 1;
      return false;
    }
    return true;
  });
  if (!files.length) {
    return {
      ok: true,
      applied: 0,
      backup: null,
      restartRequired: false,
      areas: [],
      placed: [],
      preserved,
      dependencyChanges: [],
      ...contentReport,
    };
  }

  // Per-file backup: the files this import replaces, the document text it writes beside them and the release marks it
  // sets are copied; a rollback restores exactly those and removes what the import created, never a live top folder.
  const backupFiles = files.flatMap((f) =>
    f.extract ? [f.dest, `${f.dest}.extracted.txt`] : [f.dest],
  );
  for (const item of plan ? plan.landing : []) {
    if (!item.manifestFile) continue;
    const rel = path.relative(root, item.manifestFile).replace(/\\/g, "/");
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) backupFiles.push(rel);
  }
  let replaceBytes = 0;
  let incomingBytes = 0;
  for (const f of files) {
    try {
      replaceBytes += fs.statSync(path.join(root, f.dest)).size;
    } catch {
      /* a new file: nothing to copy */
    }
    incomingBytes += Number(f.size) || 0;
  }
  const room = transaction.freeSpaceProblem({ root, replaceBytes, incomingBytes });
  if (!room.ok) return { ok: false, error: room.error, needsSpace: room.requiredBytes };
  onProgress({ id: scan.id, phase: "Backing up" });
  const { backup, stamp } = transaction.createFileBackup({
    root,
    prefix: "import",
    files: backupFiles,
    details: {
      mode: scan.mode,
      files: files.map((f) => f.dest),
      ...(plan?.landing.length ? { trustBefore: trustBefore(root, plan.landing) } : {}),
    },
  });
  // The caller journals the backup before the first file is copied, so a crash from here on can roll back.
  if (typeof onBackup === "function") onBackup(backup);

  onProgress({ id: scan.id, phase: "Installing" });
  const touched = new Set();
  const placed = new Map();
  let applied = 0;
  let current = "";
  // Documents are read after every file is in place, off the main thread (a scanned PDF waits on OCR): the copy loop
  // never stops on one.
  const extractJobs = [];
  // The helper of safe-write, with the longer waits a file of the program itself deserves (a test may inject fs and wait).
  const copyFileWithRetry = (from, to) =>
    require("./safe-write.cjs").copyFileWithRetry(from, to, {
      waits: SOURCE_FILE_WAITS_MS,
      ...(fileIo.fsApi ? { fsApi: fileIo.fsApi } : {}),
      ...(fileIo.wait ? { wait: fileIo.wait } : {}),
    });
  try {
    for (const file of files) {
      current = file.dest;
      // A path past 259 characters on Windows is written in its \\?\ form; a held file is waited for (about 8 seconds
      // in all: a virus scan, an editor, FRIDAY.exe itself), not failed on the first try.
      const { extendedPath } = require("./windows-path-limit.cjs");
      const target = extendedPath(path.join(root, file.dest));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      copyFileWithRetry(extendedPath(file.full), target);
      if (/\.json$/i.test(target)) scrubForgedMark(target);
      if (file.extract) extractJobs.push({ target, source: file.full });
      touched.add(file.area);
      const home = file.dest.split("/").slice(0, 2).join("/");
      placed.set(home, (placed.get(home) || 0) + 1);
      applied += 1;
    }
    // Content that came with a release is marked, so it is never mistaken for
    // something the owner made (and a rollback of this apply removes the mark).
    for (const item of plan ? plan.landing : []) markReleaseContent(item);
    // Only what FRIDAY's own repository holds, as it came. Another one the owner follows is tested like any import.
    if (plan && isOfficialContent(scan)) trustReleaseContent(root, plan.landing);
  } catch (error) {
    // Put everything back exactly as it was before this import started.
    const restored = transaction.restoreBackup({ root, backup });
    if (!restored || restored.ok === false) {
      // The tree is part old, part new: never "rolled back". The backup stays (it is the only way back) and is named,
      // so the caller can keep its journal open and the next start or update run puts the old files back from it.
      return {
        ok: false,
        rolledBack: false,
        backup,
        error: `The update failed (${error.message}) and the old files could not all be put back (${
          (restored && restored.error) || "the restore did not finish"
        }); the backup is ${backup}.`,
      };
    }
    if (current && HELD_CODES.has(error && error.code)) {
      const platform = fileIo.platform || process.platform;
      const holders = await require("./windows-path-limit.cjs").listFolderHolders({
        root,
        platform,
        ...(fileIo.runHolders ? { run: fileIo.runHolders } : {}),
      });
      return {
        ok: false,
        rolledBack: true,
        error:
          `The file ${current} is held by another program (often FRIDAY.exe, an editor, or a virus scan). ` +
          "Close it and run npm run update:root again; nothing was changed." +
          (holders.length
            ? ` Running from this folder: ${holders.map((h) => `${h.name} (${h.pid})`).join(", ")}.`
            : ""),
      };
    }
    // On Windows a path past 260 characters fails like a missing file: say the real cause.
    const tooLong =
      process.platform === "win32" && String(error && error.path ? error.path : "").length >= 260;
    return {
      ok: false,
      rolledBack: true,
      error: `Import failed and was rolled back: ${error.message}${
        tooLong
          ? " (a path here is longer than Windows allows: move the FRIDAY folder somewhere shorter, for example C:\\FRIDAY-AI-ASSISTANT or D:\\FRIDAY, or turn on long paths)"
          : ""
      }`,
    };
  }

  if (extractJobs.length) {
    await extractDocumentsBeside(extractJobs, {
      ...(fileIo.extractAsync ? { extractAsync: fileIo.extractAsync } : {}),
    });
  }

  const restartRequired = [...touched].some((area) => !HOT_AREAS.has(area));
  if (!keepBackup) {
    try {
      fs.rmSync(backup, { recursive: true, force: true });
    } catch {
      /* keep it if the OS holds a handle */
    }
  }
  return {
    ok: true,
    applied,
    capabilities: waitingCapabilities(
      root,
      files.map((f) => f.dest),
    ),
    backup: keepBackup ? backup : null,
    areas: [...touched],
    placed: [...placed.entries()].map(([dir, count]) => ({ dir, files: count })),
    restartRequired,
    preserved,
    ...contentReport,
    dependencyChanges: files
      .map((f) => {
        const hit = DEPENDENCY_FILES.find(([pattern]) => pattern.test(f.dest));
        return hit ? { file: f.dest, command: hit[1] } : null;
      })
      .filter(Boolean),
    at: stamp,
  };
}

/** Restore a backup produced by applyImport. */
function rollbackImport({ root, backup }) {
  let before = null;
  try {
    before = JSON.parse(
      fs.readFileSync(path.join(String(backup), "import-manifest.json"), "utf8"),
    ).trustBefore;
  } catch {
    /* an older backup: what it puts back is tested again */
  }
  const done = transaction.restoreBackup({ root, backup });
  if (done.ok && before && typeof before === "object")
    require("./capability-trust.cjs").edit(root, (rows) => {
      for (const [id, row] of Object.entries(before)) {
        if (row) rows[id] = row;
        else delete rows[id];
      }
    });
  return done;
}

/**
 * What decides where the files of a staged import go. A scan travels over IPC and is kept on disk without all of it, so
 * the rest (the kind and name a manifest declares, the packages in a mixed drop) is read again from the same staged
 * files: apply places every file exactly where the preview said, a skill under skills/ and never under modules/.
 */
function placementInfo(scan, contentRoot) {
  const said = {
    mode: scan.mode,
    packageName: scan.packageName,
    manifestKind: scan.manifestKind,
    manifestName: scan.manifestName,
    layout: scan.layout || undefined,
  };
  const info = { ...inspectPackage(contentRoot, scan.packageName || path.basename(contentRoot)) };
  for (const [key, value] of Object.entries(said)) if (value !== undefined) info[key] = value;
  return { ...info, packages: scan.mode === "loose" ? discoverPackages(contentRoot) : undefined };
}

/**
 * A scan after its staged files were edited or repaired: a manifest that reads now makes a pack of what was loose files,
 * so what it is, and with it where every file goes, is worked out again. The id stays.
 */
function refreshScan(scan) {
  const contentRoot = scan?.contentRoot;
  if (!contentRoot || !fs.existsSync(contentRoot)) return scan;
  if (scan.layout) return { ...scan, edited: true };
  const info = inspectPackage(contentRoot, scan.packageName || path.basename(contentRoot));
  const { manifestKind: _kind, manifestName: _name, ...rest } = scan;
  return {
    ...rest,
    mode: info.mode,
    label: info.label,
    ...(info.manifestKind ? { manifestKind: info.manifestKind } : {}),
    ...(info.manifestName ? { manifestName: info.manifestName } : {}),
  };
}

/**
 * Every file of a staged import with the place it would go to, worked out the way applyImport does it. `hot` files are
 * content; the others are FRIDAY's own code and settings.
 */
function stagedPlacements(scan) {
  const contentRoot = scan?.contentRoot;
  if (!contentRoot || !fs.existsSync(contentRoot)) return [];
  const info = placementInfo(scan, contentRoot);
  return walk(contentRoot).map((file) => {
    const verdict = classify(file.path, { ...info, full: file.full });
    return { ...file, dest: verdict.dest, area: verdict.area, hot: verdict.hot };
  });
}

/** How many documents are read at once after an import: each one may hold a worker thread and an OCR process. */
const EXTRACT_CONCURRENCY = 2;

/**
 * Writes `<target>.extracted.txt` beside an imported document. The bytes are read without blocking and the document
 * is read through `extractAsync`, which runs a PDF, an archive or a large office file in a worker thread, so the main
 * process (every window, IPC, voice and the tray) keeps working while a scanned PDF waits on OCR. Best-effort: the
 * original file is already copied.
 */
async function extractDocumentBeside(
  target,
  source,
  { extractAsync = documents.extractAsync } = {},
) {
  try {
    const bytes = await fs.promises.readFile(source);
    const extracted = await extractAsync({ filename: path.basename(source), bytes });
    const text = String(extracted?.text || "").trim();
    if (!text) return;
    await fs.promises.writeFile(`${target}.extracted.txt`, text, "utf8");
  } catch {
    /* extract is best-effort; the original file is already copied */
  }
}

/** Reads every imported document, EXTRACT_CONCURRENCY at a time. */
async function extractDocumentsBeside(jobs, options = {}) {
  let next = 0;
  const lane = async () => {
    while (next < jobs.length) {
      const job = jobs[next];
      next += 1;
      await extractDocumentBeside(job.target, job.source, options);
    }
  };
  await Promise.all(Array.from({ length: Math.min(EXTRACT_CONCURRENCY, jobs.length) }, lane));
}

const KIND_TREE = {
  skill: "skills",
  tool: "tools",
  agent: "agents",
  module: "modules",
  plugin: "plugins",
  workflow: "workflows",
};

/**
 * Sandbox-verify each discovered pack with capability-verify (the same module
 * the *-forge.ts sandboxVerify path uses). Packs without a runnable tree are
 * skipped honestly instead of faking a pass.
 */
async function verifyStagedPacks({ root, scan, roots }) {
  const contentRoot = scan?.contentRoot;
  if (!root || !contentRoot || !fs.existsSync(contentRoot)) {
    return { ok: false, error: "This import is no longer staged — scan it again.", packs: [] };
  }
  const info = inspectPackage(contentRoot, scan.packageName || path.basename(contentRoot));
  const pending = [];
  if (info.mode === "manifest" && info.manifestKind) {
    pending.push({
      dir: "",
      kind: info.manifestKind,
      name: info.manifestName || info.packageName,
    });
  }
  const nested = discoverPackages(contentRoot);
  for (const [dir, pkg] of nested) {
    pending.push({ dir, kind: pkg.kind, name: pkg.name });
  }

  const packs = [];
  for (const item of pending) {
    const tree = KIND_TREE[item.kind];
    const dir = path.join(contentRoot, item.dir);
    if (!tree) {
      packs.push({
        id: item.name,
        kind: item.kind,
        ok: true,
        skipped: true,
        detail: "no forge verify for this kind",
      });
      continue;
    }
    const shaped = packShape.detectPackShape({
      filename: `${item.kind}.json`,
      kind: item.kind,
      manifestName: `${item.kind}.json`,
    });
    // A toolkit of FRIDAY itself runs inside the app, on its code and services: its own tests cover it, the sandbox cannot.
    if ((shaped.tree || tree) === "tools") {
      const lifecycle = require("./tool-lifecycle.cjs");
      const pack = lifecycle.loadPack(dir);
      const bound = pack.ok ? lifecycle.boundToFriday(pack) : "";
      if (bound) {
        packs.push({
          id: item.name,
          kind: item.kind,
          tree: "tools",
          ok: true,
          skipped: true,
          detail: `not tested in the sandbox: ${bound}`,
        });
        continue;
      }
    }
    const result = await capabilityVerify.verifyCapability(
      { root, roots },
      { id: `${tree}/${item.name}`, tree: shaped.tree || tree, dir },
      { allowInstall: false },
    );
    packs.push({
      id: item.name,
      kind: item.kind,
      tree: shaped.tree || tree,
      ok: Boolean(result.ok),
      skipped: false,
      detail: result.error || result.status || (result.ok ? "sandbox passed" : "sandbox failed"),
      status: result.status,
    });
  }

  const ok = packs.length ? packs.every((p) => p.ok || p.skipped) : true;
  return { ok, packs };
}

module.exports = {
  AREAS,
  isUserData,
  classify,
  inspectPackage,
  ensureLayout,
  scanImport,
  applyImport,
  extractDocumentBeside,
  extractDocumentsBeside,
  EXTRACT_CONCURRENCY,
  readBuiltinsManifest,
  versionNewer,
  rollbackImport,
  verifyStagedPacks,
  waitingCapabilities,
  stagedPlacements,
  refreshScan,
  filenameFromDownload,
  stageBytes,
  stageFile,
  downloadArchive,
  saveScan,
  loadScans,
  walk,
  globRegex,
  patternLines,
  gitignoreMatcher,
  CANONICAL,
  extractZip,
  extractZipDetailed,
  unlikeItsList,
  createArchive,
  listArchive,
  SOURCE_FILE_WAITS_MS,
};
