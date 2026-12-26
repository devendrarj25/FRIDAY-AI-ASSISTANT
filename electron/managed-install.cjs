/**
 * What FRIDAY installed for herself under <FRIDAY folder>\runtime\<tool>.
 *
 * Every unpack writes a small marker next to the files: the version, the
 * executable's path inside the folder and where it came from. The scan reads the
 * marker, so a tool whose folder carries its version (node-v<version>-win-x64) is
 * still found after an update moved it, and its installed version is known
 * instead of guessed.
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MARKER = ".friday-install.json";

/** Safe folder name for a tool id (same rule the installer uses). */
function toolDir(id) {
  const clean = String(id || "tool").replace(/[^\w.-]+/g, "_");
  return clean || "tool";
}

function toolRoot(root, tool) {
  return path.join(root, "runtime", toolDir(tool?.id));
}

function readMarker(root, tool) {
  if (!root) return null;
  try {
    const marker = JSON.parse(fs.readFileSync(path.join(toolRoot(root, tool), MARKER), "utf8"));
    return marker && typeof marker === "object" ? marker : null;
  } catch {
    return null;
  }
}

/** SHA-256 of a file, read in chunks (a program can be large), or "" when it cannot be read. */
function hashFile(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const hash = crypto.createHash("sha256");
    const chunk = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (n <= 0) break;
      hash.update(chunk.subarray(0, n));
    }
    return hash.digest("hex");
  } catch {
    return "";
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* already closed */
      }
    }
  }
}

/** Record a finished unpack. `binSha256` is the program's own hash at that moment, for `verifyBin`. `bin` is relative to the tool folder, with forward slashes. */
function writeMarker(root, tool, info = {}) {
  if (!root) return false;
  try {
    const dir = toolRoot(root, tool);
    fs.mkdirSync(dir, { recursive: true });
    const bin = String(info.bin || tool.archiveBin || "").replace(/\\/g, "/");
    // A program FRIDAY did not unpack (source "winget") is located, not owned: its hash is not pinned, a package
    // manager may replace it at any time.
    const located = info.source === "winget";
    const binSha256 = bin && !located ? hashFile(path.join(dir, ...bin.split("/"))) : "";
    fs.writeFileSync(
      path.join(dir, MARKER),
      JSON.stringify({
        id: tool.id,
        version: info.version || tool.pinVersion || null,
        bin,
        ...(binSha256 ? { binSha256 } : {}),
        ...(located ? { source: "winget" } : {}),
        url: info.url || tool.installerUrl || null,
        sha256: info.sha256 || tool.sha256 || null,
        at: Date.now(),
      }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * The rows of the Install Manager that the EXE also carries as a pack (electron/runtime-layout.cjs): the unpacked pack in
 * `runtime/<dir>` is the same tool, so it counts as installed and is never fetched a second time.
 */
const PACKED = Object.freeze({
  "FRIDAY Node": "node-win",
  "FRIDAY Python embed": "python-embed",
  "FRIDAY pip bootstrap": "get-pip",
});

/** The unpacked pack of a tool: `{ bin, version, marker: null }`, or null when the EXE carries none or it is not unpacked. */
function packedBin(root, tool, exists) {
  const id = PACKED[tool.id];
  if (!id) return null;
  const layout = require("./runtime-layout.cjs");
  const bin = layout.entryFile(path.join(root, "runtime"), id);
  if (!bin || !exists(bin)) return null;
  let version = null;
  try {
    const stamp = JSON.parse(
      fs.readFileSync(path.join(path.dirname(bin), ".friday-pack.json"), "utf8"),
    );
    if (stamp?.id === id && stamp.version) version = String(stamp.version);
  } catch {
    /* no record beside it: the version is not guessed */
  }
  return { bin, version, marker: null };
}

/**
 * Where a place FRIDAY recorded with its full path lies now: `place` itself while it is inside this FRIDAY folder, else the
 * same part of it (`runtime/...`, `models/...`) inside this folder when that is there: the folder was moved, renamed or
 * copied since. A place of the PC (no such part here) is returned as it is.
 */
const ROOT_PARTS = new Set(["runtime", "models", "cache", "training", "engines", "downloads"]);
function placeNow(root, place, exists = fs.existsSync) {
  const text = String(place || "");
  if (!root || !text) return text;
  const rel = path.relative(path.resolve(root), path.resolve(text));
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return text;
  const parts = text.split(/[\\/]+/);
  for (let i = 1; i < parts.length; i += 1) {
    if (!ROOT_PARTS.has(parts[i].toLowerCase())) continue;
    const here = path.join(root, ...parts.slice(i));
    if (exists(here)) return here;
  }
  return text;
}

/**
 * The installed executable and its version, or null. The marker wins; a folder
 * from before markers existed is found by the tool's pinned path; the copy the
 * EXE brought is the last answer (`packedBin`).
 */
function installedBin(root, tool, exists = fs.existsSync) {
  if (!root || !tool) return null;
  const base = toolRoot(root, tool);
  const marker = readMarker(root, tool);
  if (marker?.bin) {
    // A program a package manager put elsewhere (winget, an MSI) is recorded with its full path.
    // The marker keeps forward slashes; the path returned is in this platform's own form.
    const bin = path.isAbsolute(String(marker.bin))
      ? path.normalize(String(marker.bin))
      : path.join(base, ...String(marker.bin).split("/"));
    if (exists(bin)) return { bin, version: marker.version || tool.pinVersion || null, marker };
  }
  if (tool.archiveBin) {
    const bin = path.join(base, ...String(tool.archiveBin).split("/"));
    if (exists(bin)) return { bin, version: tool.pinVersion || null, marker: null };
  }
  return packedBin(root, tool, exists);
}

/**
 * Whether the program in a FRIDAY-managed folder is still the one the marker recorded. The marker's version is only
 * believed when the program's SHA-256 equals the one stored at install time; a program that was swapped, damaged or
 * installed before hashes were recorded is `ok: false` (so it is installed again, never "reused").
 * `{ ok: true, managed: false }` when FRIDAY has no marked copy of the tool.
 */
function verifyBin(root, tool, hash = hashFile) {
  const found = installedBin(root, tool);
  if (!found?.marker) return { ok: true, managed: false };
  if (found.marker.source === "winget") return { ok: true, managed: false };
  const recorded = String(found.marker.binSha256 || "").toLowerCase();
  if (!recorded) return { ok: false, managed: true, reason: "no program hash was recorded" };
  const actual = String(hash(found.bin) || "").toLowerCase();
  if (actual !== recorded)
    return { ok: false, managed: true, reason: "the program differs from what was installed" };
  return { ok: true, managed: true };
}

module.exports = {
  MARKER,
  toolDir,
  toolRoot,
  readMarker,
  writeMarker,
  installedBin,
  placeNow,
  hashFile,
  verifyBin,
};
