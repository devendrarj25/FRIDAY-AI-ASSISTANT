// FRIDAY · agents/core/duplicate-file-cleaner
//
// Files that are the same to the last byte, whatever their names say. Without a folder it looks at Documents, Downloads
// and Pictures together, so a photo copied from one to the other is found too. The copy nearest to the top stays.
const os = require("node:os");
const path = require("node:path");
const {
  agentFiles,
  changer,
  isFolder,
  notThere,
  planned,
  remove,
  walk,
} = require("../shared/file-job.cjs");

const HOME_FOLDERS = ["Documents", "Downloads", "Pictures"];

async function look({ folder, depth = 6 } = {}, ctx = {}) {
  if (folder && !isFolder(folder)) return notThere(folder);
  const places = folder
    ? [folder]
    : [...new Set(HOME_FOLDERS.map((name) => agentFiles.defaultFolder(name)))].filter(
        // A missing one reads as the home folder, which also holds what programs keep for themselves.
        (place) => isFolder(place) && path.relative(place, os.homedir()) !== "",
      );
  const files = [];
  let more = false;
  for (const place of places) {
    const found = await walk(place, { depth, signal: ctx.signal });
    files.push(...found.files);
    more ||= found.more;
  }
  // The one with the shortest way to it is the one its owner knows; the oldest of two such is the original.
  const deep = (file) => file.path.split(path.sep).length;
  files.sort((a, b) => deep(a) - deep(b) || a.mtime - b.mtime);
  const groups = await agentFiles.sameFiles(files, { signal: ctx.signal });
  const rows = groups
    .flatMap(([kept, ...copies]) =>
      copies.map(({ name, path: file, bytes }) => ({
        name,
        path: file,
        bytes,
        sameAs: kept.path,
        reason: `the same as ${kept.path}`,
      })),
    )
    .sort((a, b) => b.bytes - a.bytes);
  return planned({
    folder: places.join(", "),
    scanned: files.length,
    rows,
    more,
    verb: "remove as an exact copy",
    extra: { groups: groups.length },
  });
}

module.exports = changer({ look, act: remove });
