// FRIDAY · tools/filesystem/files · lib/file-read (was tools/filesystem/file-read)
//
// A text file inside the FRIDAY folder, in whatever encoding Windows wrote it. A longer file is cut, and says so.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const { locate, decodeText } = require(path.join(ELECTRON, "workspace-file.cjs"));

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
  return locate(root, inputPath);
}

const MAX_BYTES = 50_000_000;

async function run({ path: rel, maxChars = 200000, root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  if (!rel) return { ok: false, error: "A file path is required." };
  const resolved = inside(dir, rel);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path) || !fs.statSync(resolved.path).isFile()) {
    return { ok: false, error: "File not found." };
  }
  const { size } = fs.statSync(resolved.path);
  if (size > MAX_BYTES)
    return { ok: false, error: "That file is over 50 MB, too long to read as text." };
  const read = decodeText(fs.readFileSync(resolved.path));
  if (!read) return { ok: false, error: "That file looks binary — I will not decode it as text." };
  const cap = Number(maxChars) || 200000;
  return {
    ok: true,
    path: resolved.relative,
    bytes: size,
    text: read.text.slice(0, cap),
    ...(read.text.length > cap ? { truncated: true, chars: read.text.length } : {}),
  };
}

module.exports = { run };
