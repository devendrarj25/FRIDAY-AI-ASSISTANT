// FRIDAY · tools/filesystem/files · lib/find-duplicates (was tools/filesystem/find-duplicates)
//
// SHA-1 groups inside the FRIDAY folder. Read-only.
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

const MAX_FILES = 5000;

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

async function run({ folder = ".", root } = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  const resolved = inside(dir, folder);
  if (!resolved.ok) return resolved;
  if (!fs.existsSync(resolved.path)) return { ok: false, error: "Folder not found." };
  const files = walkFiles(resolved.path, MAX_FILES + 1);
  const truncated = files.length > MAX_FILES;
  if (truncated) files.length = MAX_FILES;
  // Only files of one size can be copies of each other; empty files are not copies of anything.
  const bySize = new Map();
  for (const file of files) {
    try {
      const { size } = fs.statSync(file);
      if (size) bySize.set(size, [...(bySize.get(size) || []), file]);
    } catch {
      /* gone meanwhile */
    }
  }
  const byHash = new Map();
  for (const file of [...bySize.values()].filter((list) => list.length > 1).flat()) {
    let hash = null;
    try {
      const digest = crypto.createHash("sha1");
      await pipeline(fs.createReadStream(file), digest);
      hash = digest.digest("hex");
    } catch {
      continue;
    }
    const rel = path.relative(dir, file).replace(/\\/g, "/");
    const list = byHash.get(hash) || [];
    list.push(rel);
    byHash.set(hash, list);
  }
  const duplicates = [...byHash.entries()]
    .filter(([, names]) => names.length > 1)
    .map(([sha1, names]) => ({ sha1, count: names.length, files: names }));
  return {
    ok: true,
    scanned: files.length,
    duplicateGroups: duplicates.length,
    answer: duplicates.length
      ? `${duplicates.length} group${duplicates.length === 1 ? "" : "s"} of exact copies among ${files.length} files: ${duplicates
          .slice(0, 5)
          .map((row) => row.files.slice(0, 3).join(" = "))
          .join("; ")}${duplicates.length > 5 ? ` and ${duplicates.length - 5} more groups` : ""}.`
      : `No duplicates: ${files.length} file${files.length === 1 ? "" : "s"} compared.`,
    duplicates,
    ...(truncated
      ? {
          truncated: true,
          note: `Only the first ${MAX_FILES} files were compared. Ask for a smaller folder to see the rest.`,
        }
      : {}),
  };
}

module.exports = { run };
