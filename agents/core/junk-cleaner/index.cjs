// FRIDAY · agents/core/junk-cleaner
//
// What programs leave behind in a folder: temporary and cache files, old logs, editor and merge leftovers, Python and
// test output, empty downloads and empty folders. Each row says why it is on the list, and the owner can untick any of
// it. Files that are empty on purpose (markers, locks) and everything younger than the cutoff stay.
const fs = require("node:fs");
const path = require("node:path");
const {
  DAY,
  agentFiles,
  changer,
  isFolder,
  notThere,
  planned,
  remove,
  walk,
} = require("../shared/file-job.cjs");

/** By name, once older than the cutoff. */
const OLD = [
  ["temporary file", /\.(?:tmp|temp)$|^~\$|^~.*\.tmp$/i],
  ["unfinished download", /\.(?:crdownload|part|partial)$/i],
  ["cache file", /\.cache$|^thumbs\.db$|^\.ds_store$/i],
  ["old log", /\.log(?:\.\d+)?$/i],
  ["editor leftover", /\.(?:swp|swo)$|[^.]~$/i],
  ["merge leftover", /\.(?:orig|rej)$/i],
  ["compiled Python", /\.py[co]$/i],
];
/** Empty on purpose. */
const MARKER =
  /^\.|^__init__\.py$|\.(?:lock|typed|pid|flag|keep|gitkeep|done|ok)$|^(?:keep|done|ok)$/i;
/** Folders a program makes again by itself, when what is in them says so. */
const BUILT = [
  ["compiled Python", "__pycache__", () => true],
  ["test coverage report", "coverage", (inside) => inside("lcov.info") || inside("lcov-report")],
  ["test coverage report", "htmlcov", (inside) => inside("index.html")],
];

const sizeOf = async (folder, ctx) =>
  (await walk(folder, { depth: 8, signal: ctx.signal })).files.reduce(
    (sum, file) => sum + file.bytes,
    0,
  );

async function look(
  { folder = agentFiles.defaultFolder("Downloads"), olderThanDays = 14 } = {},
  ctx = {},
) {
  if (!isFolder(folder)) return notThere(folder);
  const days = Math.max(0, Number(olderThanDays) || 0);
  // No age asked for means every file, one written this very moment too.
  const cutoff = days ? Date.now() - days * DAY : Infinity;
  const built = (name, full) =>
    BUILT.find(
      ([, wanted, test]) =>
        name === wanted && test((entry) => fs.existsSync(path.join(full, entry))),
    );
  const { files, folders, more } = await walk(folder, {
    depth: 6,
    signal: ctx.signal,
    enter: (name, full) => !built(name, full),
  });
  const rows = [];
  for (const { name, path: file, bytes, mtime } of files) {
    const rule = mtime <= cutoff && OLD.find(([, form]) => form.test(name));
    if (rule) rows.push({ name, path: file, bytes, reason: rule[0] });
    else if (bytes === 0 && mtime <= cutoff && !MARKER.test(name))
      rows.push({ name, path: file, bytes, reason: "empty file" });
  }
  for (const { name, path: full } of folders) {
    const kind = built(name, full);
    if (kind)
      rows.push({ name, path: full, bytes: await sizeOf(full, ctx), reason: `${kind[0]} folder` });
    else if (fs.readdirSync(full).length === 0)
      rows.push({ name, path: full, bytes: 0, emptyFolder: true, reason: "empty folder" });
  }
  rows.sort((a, b) => b.bytes - a.bytes);
  const reasons = {};
  for (const row of rows) reasons[row.reason] = (reasons[row.reason] || 0) + 1;
  return planned({
    folder,
    scanned: files.length,
    rows,
    more,
    verb: "clean up",
    extra: { olderThanDays: days, reasons },
  });
}

module.exports = changer({ look, act: remove });
