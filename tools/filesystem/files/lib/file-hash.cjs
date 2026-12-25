// FRIDAY · tools/filesystem/files · lib/file-hash (was tools/filesystem/file-hash)
//
// node:crypto checksum of a file inside the FRIDAY folder. A checksum tells nothing of a file with keys, so any file.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const { locate } = require(path.join(ELECTRON, "workspace-file.cjs"));

function workspaceRoot(input = {}) {
  const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
  return input.root || contract.rootFromEnv();
}

function needRoot(root) {
  if (root) return null;
  return {
    ok: false,
    error: "No FRIDAY folder is selected — choose the FRIDAY folder first.",
  };
}

function inside(root, inputPath) {
  return locate(root, inputPath, { keys: true });
}

const crypto = require("node:crypto");
const { pipeline } = require("node:stream/promises");

const ALGORITHMS = new Set(["sha256", "sha1", "md5"]);

async function run({ path: rel, algorithm = "sha256", root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  if (!rel) return { ok: false, error: "A file path is required." };
  const algo = String(algorithm || "sha256").toLowerCase();
  if (!ALGORITHMS.has(algo))
    return { ok: false, error: "algorithm must be one of: sha256, sha1, md5." };
  const resolved = inside(dir, rel);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path) || !fs.statSync(resolved.path).isFile()) {
    return { ok: false, error: "File not found." };
  }
  const digest = crypto.createHash(algo);
  // In pieces: a file of several GB does not fit in memory at once.
  await pipeline(fs.createReadStream(resolved.path), digest);
  const hash = digest.digest("hex");
  return {
    ok: true,
    path: resolved.relative,
    algorithm: algo,
    [algo]: hash,
    bytes: fs.statSync(resolved.path).size,
  };
}

module.exports = { run };
