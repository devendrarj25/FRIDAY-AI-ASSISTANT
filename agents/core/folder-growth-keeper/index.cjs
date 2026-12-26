// FRIDAY · agents/core/folder-growth-keeper
//
// How a folder grew since the last time: files and size now, against the figures it wrote down before. The figures
// stand in one small file in the folder itself, and writing them asks like any other change.
const fs = require("node:fs");
const path = require("node:path");
const {
  agentFiles,
  changer,
  humanSize,
  isFolder,
  notThere,
  plural,
  totalOf,
  walk,
} = require("../shared/file-job.cjs");

const NOTE = ".friday-folder-growth.json";

function lastTime(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    return Number.isFinite(saved.files) && Number.isFinite(saved.bytes) ? saved : null;
  } catch {
    return null;
  }
}

const signed = (value, text) => `${value < 0 ? "−" : "+"}${text}`;

async function look({ folder = agentFiles.defaultFolder("Documents") } = {}, ctx = {}) {
  if (!isFolder(folder)) return notThere(folder);
  const found = await walk(folder, { depth: 8, max: 100_000, signal: ctx.signal });
  const files = found.files.filter((file) => file.name !== NOTE);
  const bytes = totalOf(files);
  const note = path.join(folder, NOTE);
  const before = lastTime(note);
  const change = before && { files: files.length - before.files, bytes: bytes - before.bytes };
  const since = before?.at ? new Date(before.at).toISOString().slice(0, 10) : "the last time";
  return {
    ok: true,
    folder,
    scanned: files.length,
    bytes,
    size: humanSize(bytes),
    previous: before,
    change,
    ...(found.more ? { more: true } : {}),
    candidates: [
      { name: NOTE, path: note, bytes: 0, size: "1 KB", reason: "write today's figures down" },
    ],
    count: 1,
    actionable: true,
    summary: `${folder} holds ${plural(files.length, "file")}, ${humanSize(bytes)}. ${
      change
        ? `Since ${since}: ${signed(change.files, plural(Math.abs(change.files), "file"))}, ${signed(change.bytes, humanSize(Math.abs(change.bytes)))}.`
        : "There is no earlier figure to compare with."
    }`,
  };
}

async function act([row], input, ctx) {
  if (!row || (Array.isArray(input.only) && !input.only.includes(row.path))) return {};
  const { scanned, bytes, summary } = await look(input, ctx);
  await fs.promises.writeFile(
    row.path,
    `${JSON.stringify({ at: Date.now(), files: scanned, bytes }, null, 2)}\n`,
  );
  return { wrote: row.path, summary: `${summary} Written down for the next time.` };
}

module.exports = changer({ look, act });
