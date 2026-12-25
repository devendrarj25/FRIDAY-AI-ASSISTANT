// FRIDAY · tools/filesystem/files · lib/replace-in-file (was tools/automation/replace-in-file)
//
// Find and replace in one text file of the FRIDAY folder. The gate has asked before this runs, so it writes unless
// `dryRun` is given. The file keeps its own encoding and line ends, and a copy of the old one goes to backup/toolkits.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const { locate, decodeText, encodeText } = require(path.join(ELECTRON, "workspace-file.cjs"));

const MAX_BYTES = 50_000_000;

async function run({ path: rel, find, replace = "", dryRun = false, root } = {}) {
  const dir = root || contract.rootFromEnv();
  if (!dir) return { ok: false, error: "No FRIDAY folder is selected." };
  if (!rel || find == null || find === "")
    return { ok: false, error: "A path and a find string are required." };
  const resolved = locate(dir, rel);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path) || !fs.statSync(resolved.path).isFile()) {
    return { ok: false, error: "File not found." };
  }
  if (fs.statSync(resolved.path).size > MAX_BYTES)
    return { ok: false, error: "That file is over 50 MB, too long to change as text." };
  const before = fs.readFileSync(resolved.path);
  const read = decodeText(before);
  if (!read)
    return { ok: false, error: "That file is not a text file, so FRIDAY does not change it." };
  const { text } = read;
  // Text that was typed with plain line ends also finds lines that end the Windows way.
  const windows = /\r\n/.test(text) && !/(?:^|[^\r])\n/.test(text);
  const own = (value) =>
    windows ? String(value).replace(/\r?\n/g, "\r\n") : String(value).replace(/\r\n/g, "\n");
  const parts = text.includes(String(find)) ? text.split(String(find)) : text.split(own(find));
  const count = parts.length - 1;
  const answer = { ok: true, path: resolved.relative, dryRun: Boolean(dryRun) };
  if (!count)
    return { ...answer, replacements: 0, note: "That text is not in the file; nothing changed." };
  if (dryRun) return { ...answer, replacements: count, note: "Nothing was changed yet." };
  const next = encodeText(parts.join(own(replace)), read.encoding);
  if (!next)
    return {
      ok: false,
      error:
        "This file is saved in an old Windows encoding that has no such letters. Save it as UTF-8 first, then try again.",
    };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(dir, "backup", "toolkits", "files", stamp, resolved.relative);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, before);
  fs.writeFileSync(resolved.path, next);
  return {
    ...answer,
    replacements: count,
    backup: path.relative(dir, backup).replace(/\\/g, "/"),
  };
}

module.exports = { run };
