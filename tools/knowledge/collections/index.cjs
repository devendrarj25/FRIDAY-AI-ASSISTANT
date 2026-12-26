// FRIDAY · tools/knowledge/collections · Collections
//
// The owner's collections (Library > Collections) for an agent, a workflow or the model: which ones there are, what
// stands in one, and the passages that answer a question. electron/library-collections.cjs reads them. A passage or a
// source the owner marked private, or that reads like private details, is left out here and only counted: the owner asks
// for those in chat, where the turn stays on this PC.
const path = require("node:path");

const TITLE = "Collections";
const store = (ctx) =>
  ctx?.deps?.collections ??
  require(
    path.join(__dirname, "..", "..", "..", "electron", "library-collections.cjs"),
  ).collections(ctx?.root ? { fallback: ctx.root } : {});

const words = (text) =>
  String(text || "")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) || [];

/** The collection with this name, or the only one whose name holds every word of it. */
function find(items, name) {
  const want = words(name).filter((word) => !["the", "my", "collection"].includes(word));
  const exact = items.find(
    (row) => row.id === name || words(row.name).join(" ") === want.join(" "),
  );
  if (exact) return exact;
  const holds = items.filter(
    (row) => want.length && want.every((word) => words(row.name).includes(word)),
  );
  return holds.length === 1 ? holds[0] : null;
}
const missing = (items, name) => ({
  ok: false,
  error: `There is no collection called "${name}".${items.length ? ` There ${items.length === 1 ? "is" : "are"}: ${items.map((row) => row.name).join(", ")}.` : " There is none yet."}`,
});

function list(_params, ctx) {
  const { items } = store(ctx).list();
  return {
    ok: true,
    text: items.length
      ? items
          .map((row) => `${row.name}: ${row.files} files${row.about ? `, ${row.about}` : ""}`)
          .join("\n")
      : "There is no collection yet.",
    collections: items.map((row) => ({
      name: row.name,
      about: row.about,
      files: row.files,
      sources: row.sources.length,
      private: row.keepsLocal,
    })),
  };
}

function sources({ collection }, ctx) {
  const { items } = store(ctx).list();
  const row = find(items, collection);
  if (!row) return missing(items, collection);
  const open = row.sources.filter((source) => !row.private && !source.private);
  const hidden = row.sources.length - open.length;
  return {
    ok: true,
    name: row.name,
    sources: open.map((source) => ({
      title: source.title,
      kind: source.kind,
      files: source.read?.files ?? 0,
      ...(source.read?.error ? { problem: source.read.error } : {}),
    })),
    ...(hidden ? { privateSources: hidden } : {}),
    text:
      [
        ...open.map(
          (source) => `${source.title} (${source.kind}, ${source.read?.files ?? 0} files)`,
        ),
        hidden ? `${hidden} private, not named here` : "",
      ]
        .filter(Boolean)
        .join("\n") || `${row.name} is empty.`,
  };
}

async function search({ question, collection, limit = 5 }, ctx) {
  const { items } = store(ctx).list();
  const rows = collection ? [find(items, collection)].filter(Boolean) : items;
  if (collection && !rows.length) return missing(items, collection);
  const found = await store(ctx).search(question, {
    ids: rows.map((row) => row.id),
    limit,
    private: false,
  });
  const held = found.heldBack
    ? `${found.heldBack} private ${found.heldBack === 1 ? "passage was" : "passages were"} left out; ask for ${found.heldBack === 1 ? "it" : "them"} in chat.`
    : "";
  return {
    ok: true,
    passages: found.passages.map((row) => ({
      collection: row.collection.name,
      file: row.title,
      part: `${row.part} of ${row.of}`,
      text: row.text,
    })),
    ...(found.heldBack ? { heldBack: found.heldBack } : {}),
    text:
      [
        ...found.passages.map((row) => `[${row.title}, ${row.collection.name}]\n${row.text}`),
        held,
        ...found.problems.map((row) => `${row.title} could not be read: ${row.error}`),
      ]
        .filter(Boolean)
        .join("\n\n") || "Nothing in your collections speaks of that.",
  };
}

const ACTIONS = { list, sources, search };

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.hasOwn(ACTIONS, name))
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
