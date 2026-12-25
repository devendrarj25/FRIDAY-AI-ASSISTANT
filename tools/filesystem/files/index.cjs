// FRIDAY · tools/filesystem/files · Files
//
// List, read, search, hash and organise files inside the FRIDAY folder; write, copy, move and delete with backups.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Files";
const path = require("node:path");

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

/**
 * A kernel-backed action has no body here: the desktop runs it through the kernel's tool.exec, after the gate
 * (and, above safe, with the owner's one-time token), so the kernel's argument policy and backups apply.
 */
const kernel = (tool) => () => ({
  ok: false,
  needsKernel: true,
  kernelTool: tool,
  error: "This action runs in the FRIDAY kernel. Use it from the FRIDAY desktop app.",
});

const ACTIONS = {
  list: pass("file-list"),
  tree: pass("file-tree"),
  read: async (input) => {
    const { format, ...rest } = input;
    // JSON is read whole: a part of it is never valid.
    const read = await lib("file-read").run(
      format === "json" ? { ...rest, maxChars: Number.MAX_SAFE_INTEGER } : rest,
    );
    if (!read || !read.ok || format !== "json") return read;
    try {
      const { text, ...about } = read;
      return { ...about, json: JSON.parse(text) };
    } catch (error) {
      return {
        ok: false,
        path: read.path,
        error: `Not valid JSON: ${String(error.message || error)}`,
      };
    }
  },
  stat: pass("file-stat"),
  identify: kernel("fs.identify"),
  search: pass("file-search"),
  hash: pass("file-hash"),
  find_duplicates: pass("find-duplicates"),
  text_stats: pass("text-stats"),
  write: kernel("fs.write"),
  mkdir: kernel("fs.mkdir"),
  copy: kernel("fs.copy"),
  move: kernel("fs.move"),
  rename: kernel("fs.move"),
  replace: pass("replace-in-file"),
  organize: (input, ctx) => lib("file-organizer").run(input, ctx),
  delete: kernel("fs.delete"),
};

/** Arguments for the kernel tool of an action whose params differ from the kernel's own. */
const kernelArgs = {
  rename: ({ path: from, name }) => {
    const base = String(name || "");
    // Checked for both separators and a drive or stream colon, so it holds on Windows too.
    if (!base || /[\\/:]/.test(base) || base === "." || base === "..") {
      throw new Error("The new name must be a plain file name, without a folder.");
    }
    const source = String(from || "");
    const parent = path.posix.dirname(source.replace(/\\/g, "/"));
    return { from: source, to: parent === "." ? base : `${parent}/${base}` };
  },
};

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params, ctx);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS), kernelArgs };
