// FRIDAY · tools/documents/documents · lib/read-document
//
// The text (and rows) of a PDF, Word, Excel, CSV or text file in the FRIDAY folder, read by
// electron/document-extract.cjs in its worker, so a long PDF never stops the app.
const fs = require("node:fs");
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const { locate } = require(path.join(ELECTRON, "workspace-file.cjs"));

async function run({ path: rel, root } = {}) {
  const dir = root || contract.rootFromEnv();
  if (!dir)
    return { ok: false, error: "No FRIDAY folder is selected — choose the FRIDAY folder first." };
  if (!rel) return { ok: false, error: "A document path is required." };
  const resolved = locate(dir, rel);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path) || !fs.statSync(resolved.path).isFile())
    return { ok: false, error: "File not found." };
  const documents = require(path.join(ELECTRON, "document-extract.cjs"));
  const extracted = await documents.extractAsync({
    filename: path.basename(resolved.path),
    bytes: fs.readFileSync(resolved.path),
    keepHeaders: true,
  });
  return { ...extracted, ok: !extracted.error, path: resolved.relative };
}

module.exports = { run };
