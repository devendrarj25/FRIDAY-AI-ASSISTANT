// FRIDAY · tools/filesystem/archives · lib/archive-list (was tools/filesystem/archive-list)
//
// Delegates to electron/importer.cjs listArchive().
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));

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
  return contract.resolveInside(root, inputPath);
}

async function run({ archive, root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  if (!archive) return { ok: false, error: "An archive path is required." };
  const src = inside(dir, archive);
  if (!src.ok) return src;
  if (!fs.existsSync(src.path) || !fs.statSync(src.path).isFile())
    return { ok: false, error: `There is no archive ${src.relative}.` };
  const { listArchive } = require(path.join(ELECTRON, "importer.cjs"));
  const listed = listArchive(src.path);
  if (!listed.ok)
    return /contained no files|not a zip|unsupported/i.test(String(listed.error))
      ? { ok: false, error: `${src.relative} is not a zip, tar or tar.gz archive FRIDAY can open.` }
      : listed;
  return {
    ok: true,
    archive: src.relative,
    count: listed.entries.length,
    entries: listed.entries,
  };
}

module.exports = { run };
