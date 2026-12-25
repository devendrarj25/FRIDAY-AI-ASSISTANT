// FRIDAY · tools/filesystem/files · lib/file-search (was tools/filesystem/file-search)
//
// File names and the lines of text files inside the FRIDAY folder, from a bounded walk that says when it stopped early.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const { locate, decodeText } = require(path.join(ELECTRON, "workspace-file.cjs"));
const { isSensitivePath } = require(path.join(ELECTRON, "toolkit-runtime.cjs"));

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

function walkFiles(dir, cap, out = []) {
  if (out.length >= cap) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= cap) break;
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, cap, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const MAX_FILES = 5000;
const MAX_FILE_BYTES = 5_000_000;

async function run({ folder = ".", query, maxHits = 40, root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  const q = String(query || "")
    .normalize("NFC")
    .trim()
    .toLowerCase();
  if (!q) return { ok: false, error: "A search query is required." };
  const resolved = inside(dir, folder);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path)) return { ok: false, error: "Folder not found." };
  const found = walkFiles(resolved.path, MAX_FILES + 1);
  const files = found.slice(0, MAX_FILES);
  const most = Number(maxHits) || 40;
  const shown = (file) => path.relative(dir, file).replace(/\\/g, "/");
  // A name that matches comes first: "find the file named budget" means the file, not a line that says so.
  const hits = files
    .filter((file) => path.basename(file).normalize("NFC").toLowerCase().includes(q))
    .slice(0, most)
    .map((file) => ({ path: shown(file), match: "name", text: path.basename(file) }));
  let tooLong = 0;
  let scanned = 0;
  for (const file of files) {
    if (hits.length >= most) break;
    scanned += 1;
    // The words inside a file with keys never leave it.
    if (isSensitivePath(shown(file))) continue;
    let read = null;
    try {
      if ((await fs.promises.stat(file)).size > MAX_FILE_BYTES) {
        tooLong += 1;
        continue;
      }
      read = decodeText(await fs.promises.readFile(file));
    } catch {
      continue;
    }
    if (!read) continue;
    const lines = read.text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < most; i += 1)
      if (lines[i].normalize("NFC").toLowerCase().includes(q))
        hits.push({ path: shown(file), line: i + 1, text: lines[i].slice(0, 240) });
  }
  const notes = [
    found.length > MAX_FILES ? `Only the first ${MAX_FILES} files were searched.` : "",
    tooLong ? `${tooLong} files over 5 MB were searched by name only.` : "",
    hits.length >= most ? "There may be more hits." : "",
  ].filter(Boolean);
  return {
    ok: true,
    query: q,
    scanned: hits.length >= most ? Math.max(scanned, hits.length) : files.length,
    hits,
    ...(notes.length ? { truncated: true, note: notes.join(" ") } : {}),
  };
}

module.exports = { run };
