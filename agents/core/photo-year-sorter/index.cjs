// FRIDAY · agents/core/photo-year-sorter
//
// The loose photos of one folder (Pictures when none is named) into one folder per year. The year comes from the name
// when a camera or WhatsApp wrote the day into it (IMG_20240131, IMG-20240131-WA0001), else from the file itself: a
// photo that was copied to this PC later carries the day of the copy, and its row says which of the two was used.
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

const PHOTO = /\.(?:jpe?g|png|gif|webp|heic|heif|bmp|dng|mp4|mov)$/i;
const IN_NAME = /(?<!\d)((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?!\d)/;

async function look({ folder = agentFiles.defaultFolder("Pictures"), dest } = {}, ctx = {}) {
  if (!isFolder(folder)) return notThere(folder);
  const { files } = await walk(folder, { depth: 0, signal: ctx.signal, enter: () => false });
  const years = {};
  const rows = files
    .filter((file) => PHOTO.test(file.name))
    .map(({ name, path: file, bytes, mtime }) => {
      const said = IN_NAME.exec(name)?.[1];
      const year = said || String(new Date(mtime).getFullYear());
      years[year] = (years[year] || 0) + 1;
      return {
        name,
        path: file,
        bytes,
        dest: path.join(dest || folder, year, name),
        reason: said ? "day in the name" : "day of the file",
      };
    });
  return planned({
    folder,
    scanned: files.length,
    rows,
    verb: "sort by year",
    extra: { years },
  });
}

module.exports = changer({ look, act: move });
