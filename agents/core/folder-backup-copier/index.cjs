// FRIDAY · agents/core/folder-backup-copier
//
// A folder copied to a dated place of its own. A copy that is already there, the same to the last byte, is not made
// again; one that differs gets a name beside the older one, so no backup is ever written over. Nothing is removed.
const os = require("node:os");
const path = require("node:path");
const {
  agentFiles,
  changer,
  isFolder,
  notThere,
  planned,
  plural,
  walk,
} = require("../shared/file-job.cjs");

const two = (value) => String(value).padStart(2, "0");
const today = (now = new Date()) =>
  `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;

async function look({ folder = agentFiles.defaultFolder("Documents"), dest } = {}, ctx = {}) {
  if (!isFolder(folder)) return notThere(folder);
  const target =
    dest || path.join(os.homedir(), "FRIDAY-backups", today(), path.basename(folder) || "drive");
  const inside = path.relative(folder, target);
  if (!inside || (!inside.startsWith("..") && !path.isAbsolute(inside)))
    return { ok: false, error: "The copy cannot go into the folder that is copied." };
  const { files, more } = await walk(folder, { depth: 8, signal: ctx.signal });
  if (more || files.length > 400)
    return {
      ok: false,
      error: `${folder} holds more than this agent copies at once (400 files). Say "back up ${path.basename(folder)}" for a full backup of a large folder.`,
    };
  return planned({
    folder,
    scanned: files.length,
    rows: files.map(({ name, path: file, bytes }) => ({
      name,
      path: file,
      bytes,
      relative: path.relative(folder, file),
      dest: path.join(target, path.relative(folder, file)),
      reason: "copy",
    })),
    verb: `copy to ${target}`,
    extra: { dest: target },
  });
}

async function act(rows, input, ctx) {
  const done = await agentFiles.copyAll(rows, input, ctx);
  return {
    ...done,
    summary: `${plural(done.copied.length, "file")} copied${done.already?.length ? `, ${done.already.length} were there already` : ""}${done.failed.length ? `, ${done.failed.length} could not be copied` : ""}. The originals were not touched.`,
  };
}

module.exports = changer({ look, act });
