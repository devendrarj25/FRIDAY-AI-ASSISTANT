// FRIDAY · agents/core/shared · what the agents that go through folders share
//
// One walk with limits (depth, number of files, program folders left out), sizes and ages as text, and the frame of a
// change: plan() looks and lists, run() acts on that list alone and only after the owner's yes. Removing, moving and
// copying belong to electron/agent-files.cjs.
const fs = require("node:fs");
const path = require("node:path");
const agentFiles = require("../../../electron/agent-files.cjs");

const DAY = 86_400_000;
const SKIP = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "win-unpacked",
  "$RECYCLE.BIN",
  "System Volume Information",
  ".friday-trash",
]);
/** An agent lists at most this many files, so the owner can read every one he says yes to. */
const MAX_LISTED = 400;

function humanSize(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = Number(bytes) || 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Math.round(value * 10) / 10} ${units[unit]}`;
}

const isFolder = (folder) => Boolean(fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory());

/**
 * Every file under `folder` as `{ name, path, bytes, mtime, mode }`, and its folders. `more` says that a limit ended the
 * walk early. Links are not followed; a program's own folders are named but not entered.
 */
async function walk(folder, { depth = 4, max = 20_000, signal, enter = () => true } = {}) {
  const files = [];
  const folders = [];
  let more = false;
  const visit = async (dir, level) => {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (signal?.aborted) throw new Error("stopped");
      if (files.length >= max) {
        more = true;
        return;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        folders.push({ name: entry.name, path: full, level });
        if (SKIP.has(entry.name) || !enter(entry.name, full)) continue;
        if (level < depth) await visit(full, level + 1);
        else more = true;
      } else if (entry.isFile()) {
        const stat = await fs.promises.stat(full).catch(() => null);
        if (stat)
          files.push({
            name: entry.name,
            path: full,
            bytes: stat.size,
            mtime: stat.mtimeMs,
            mode: stat.mode,
          });
      }
    }
  };
  await visit(folder, 0);
  return { files, folders, more };
}

/** The start of a text file, or "" when it cannot be read or is no text. */
async function readText(file, limit = 200_000) {
  let handle;
  try {
    handle = await fs.promises.open(file, "r");
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    return text.includes("\u0000") ? "" : text;
  } catch {
    return "";
  } finally {
    await handle?.close();
  }
}

const totalOf = (files) => files.reduce((sum, file) => sum + (Number(file.bytes) || 0), 0);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** "a.pdf, b.pdf and 4 more". */
const named = (rows, show = 3) => {
  const names = rows.map((row) => (typeof row === "string" ? row : row.name));
  return names.length > show
    ? `${names.slice(0, show).join(", ")} and ${names.length - show} more`
    : names.join(", ");
};
const notThere = (folder) => ({ ok: false, error: `There is no folder ${folder}.` });

/** What a plan answers: the rows it would change, their size, and one sentence. */
function planned({ folder, scanned, rows, verb, more = false, extra = {} }) {
  const bytes = totalOf(rows);
  const candidates = rows
    .slice(0, MAX_LISTED)
    .map((row) => ({ ...row, size: humanSize(row.bytes) }));
  const left = rows.length - candidates.length;
  return {
    ok: true,
    folder,
    scanned,
    count: rows.length,
    candidates,
    ...(left ? { left } : {}),
    ...(more ? { more: true } : {}),
    reclaim: humanSize(bytes),
    reclaimBytes: bytes,
    actionable: candidates.length > 0,
    ...extra,
    summary: rows.length
      ? `${plural(rows.length, "item")} (${humanSize(bytes)}) in ${folder} to ${verb}: ${named(rows)}.${left ? ` The first ${candidates.length} are listed; run it again for the rest.` : ""}`
      : `Nothing to ${verb} in ${folder} (${plural(scanned, "file")} looked at).`,
  };
}

/** The frame of an agent that changes files: `look(input, ctx)` lists, `act(rows, input, ctx)` does it after the yes. */
function changer({ look, act }) {
  const plan = (input = {}, ctx = {}) => look(input, ctx);
  const run = async (input = {}, ctx = {}) => {
    const preview = await look(input, ctx);
    if (!preview.ok || input.dryRun !== false) return { ...preview, dryRun: true };
    if (!input.approved)
      return { ...preview, dryRun: true, error: "This change needs an approved plan." };
    return { ...preview, dryRun: false, ...(await act(preview.candidates, input, ctx)) };
  };
  return { plan, run };
}

/** Removing: every file goes where it can be brought back from. */
async function remove(rows, input, ctx) {
  const done = await agentFiles.removeAll(rows, input, ctx);
  const freed = agentFiles.freed(rows, done);
  return {
    ...done,
    freed,
    summary: `${plural(done.deleted.length, "item")} (${freed}) went to the ${done.place === "friday-trash" ? "FRIDAY trash" : "Recycle Bin"}${done.failed.length ? `, ${done.failed.length} could not be moved there` : ""}. They can be restored from there.`,
  };
}

/** Moving: never over a file, and written down for undo. */
async function move(rows, input, ctx) {
  const done = await agentFiles.moveAll(rows, input, ctx);
  return {
    ...done,
    summary: `${plural(done.moved.length, "file")} moved${done.failed.length ? `, ${done.failed.length} stayed because they could not be moved` : ""}.${done.undo ? " Undo puts them back." : ""}`,
  };
}

/** An agent that only reads: its dry run is its run. */
const reader = (look) => ({
  plan: (input = {}, ctx = {}) => look(input, ctx),
  run: async (input = {}, ctx = {}) => ({ ...(await look(input, ctx)), dryRun: true }),
});

module.exports = {
  DAY,
  agentFiles,
  changer,
  humanSize,
  isFolder,
  move,
  named,
  notThere,
  planned,
  plural,
  readText,
  reader,
  remove,
  totalOf,
  walk,
};
