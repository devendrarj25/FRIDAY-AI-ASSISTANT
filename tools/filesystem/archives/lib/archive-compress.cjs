// FRIDAY · tools/filesystem/archives · lib/archive-compress (was tools/filesystem/archive-compress)
//
// Delegates to electron/importer.cjs createArchive().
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

async function run({ source, dest, overwrite, root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  if (!source) return { ok: false, error: "Name the file or folder to pack." };
  // Without a name the archive stands beside what it packs: "data" becomes "data.zip".
  const wanted = dest || `${String(source).replace(/[\\/]+$/, "")}.zip`;
  const src = inside(dir, source);
  const target = inside(dir, wanted);
  if (!src.ok) return src;
  if (!target.ok) return target;
  const importer = require(path.join(ELECTRON, "importer.cjs"));
  const { file: _file, ...result } = await importer.createArchive(src.path, target.path, {
    overwrite: overwrite === true,
  });
  return { ...result, source: src.relative, dest: target.relative };
}

module.exports = { run };
