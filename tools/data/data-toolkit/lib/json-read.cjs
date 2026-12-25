// FRIDAY · tools/data/data-toolkit · lib/json-read (was tools/filesystem/json-read)
//
// JSON.parse of a file inside friday-contract.resolveInside.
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

async function run({ path: rel, root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  if (!rel) return { ok: false, error: "A file path is required." };
  const resolved = inside(dir, rel);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path) || !fs.statSync(resolved.path).isFile())
    return { ok: false, error: "File not found." };
  try {
    const read = decodeText(fs.readFileSync(resolved.path));
    if (!read) return { ok: false, error: "That file is not a text file." };
    const value = JSON.parse(read.text);
    return { ok: true, path: resolved.relative, value };
  } catch (error) {
    return {
      ok: false,
      error: `${resolved.relative} is not valid JSON: ${error.message || error}`,
    };
  }
}

module.exports = { run };
