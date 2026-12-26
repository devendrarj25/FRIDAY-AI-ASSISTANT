// FRIDAY · agents/core/loose-file-sorter
//
// The loose files of one folder (the Desktop when none is named) into folders by kind. Screenshots get a folder of their
// own. Folders the owner made, shortcuts, and files of no known kind stay where they are.
const path = require("node:path");
const {
  agentFiles,
  changer,
  isFolder,
  move,
  notThere,
  planned,
  walk,
} = require("../shared/file-job.cjs");

const KINDS = [
  ["Screenshots", /^(?:screen ?shots?|screen capture|snip|स्क्रीनशॉट).*\.(?:png|jpe?g|webp|bmp)$/i],
  ["Documents", /\.(?:pdf|docx?|odt|rtf|txt|md|pptx?|odp|epub)$/i],
  ["Spreadsheets", /\.(?:xlsx?|xlsm|csv|tsv|ods)$/i],
  ["Images", /\.(?:jpe?g|png|gif|webp|heic|heif|bmp|tiff?|svg)$/i],
  ["Drawings", /\.(?:dwg|dxf|skp|rvt)$/i],
  ["Video", /\.(?:mp4|mkv|mov|avi|webm|m4v)$/i],
  ["Audio", /\.(?:mp3|wav|flac|m4a|aac|ogg|opus)$/i],
  ["Archives", /\.(?:zip|7z|rar|tar|gz|tgz)$/i],
  ["Installers", /\.(?:exe|msi|msix|appx)$/i],
];

async function look({ folder = agentFiles.defaultFolder("Desktop"), dest } = {}, ctx = {}) {
  if (!isFolder(folder)) return notThere(folder);
  const { files } = await walk(folder, { depth: 0, signal: ctx.signal, enter: () => false });
  const target = dest || path.join(folder, "Sorted");
  const kinds = {};
  const rows = files.flatMap(({ name, path: file, bytes }) => {
    const kind = KINDS.find(([, form]) => form.test(name))?.[0];
    if (!kind) return [];
    kinds[kind] = (kinds[kind] || 0) + 1;
    return [{ name, path: file, bytes, dest: path.join(target, kind, name), reason: kind }];
  });
  return planned({
    folder,
    scanned: files.length,
    rows,
    verb: "sort by kind",
    extra: { kinds, stays: files.length - rows.length },
  });
}

module.exports = changer({ look, act: move });
