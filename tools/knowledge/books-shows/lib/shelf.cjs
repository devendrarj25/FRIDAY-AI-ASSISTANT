// FRIDAY · tools/knowledge/books-shows · lib/shelf
//
// The owner's reading and watching list: one JSON file on this PC, <workspace>/config/reading-list.json. Titles may be
// books, shows or films; nothing about it is sent anywhere. A file that cannot be read is never written over.
const fs = require("node:fs");
const path = require("node:path");

const MAX_ITEMS = 2000;
const STATUS = {
  want: { book: "to read", show: "to watch", film: "to watch" },
  now: { book: "reading", show: "watching", film: "watching" },
  done: { book: "read", show: "watched", film: "watched" },
};
const fold = (text) =>
  String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();

function createShelf({ root, write, now = () => Date.now() }) {
  const file = root ? path.join(String(root), "config", "reading-list.json") : null;
  const noRoot = {
    ok: false,
    error: "No FRIDAY folder is selected. Choose the FRIDAY folder first.",
  };

  function load() {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") return [];
      throw new Error(`Your list could not be read (${error.code || error.message}).`);
    }
    let raw;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch {
      raw = null;
    }
    if (!raw || !Array.isArray(raw.items))
      throw new Error(
        "config/reading-list.json is damaged, so FRIDAY left it as it is. Fix or rename that file, then try again.",
      );
    return raw.items.filter((row) => row && typeof row.title === "string");
  }
  const save = (items) => write(file, `${JSON.stringify({ items }, null, 2)}\n`);
  const say = (row) =>
    `${row.title}${row.by ? ` by ${row.by}` : ""} (${(STATUS[row.status] || STATUS.want)[row.kind] || row.status})`;

  function add(input) {
    if (!file) return noRoot;
    const title = String(input.title || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!fold(title)) return { ok: false, error: "What should go on the list? Give a title." };
    const items = load();
    const old = items.find(
      (row) => fold(row.title) === fold(title) && (!input.kind || row.kind === input.kind),
    );
    if (input.probe) return { ok: true, probe: true, would: old ? "update" : "add", title };
    const at = new Date(now()).toISOString();
    if (old) {
      const before = JSON.stringify(old);
      if (input.status) old.status = input.status;
      if (input.by) old.by = String(input.by).trim();
      if (input.note) old.note = String(input.note).trim();
      if (JSON.stringify(old) === before)
        return {
          ok: true,
          changed: false,
          item: old,
          count: items.length,
          answer: `Already on your list: ${say(old)}.`,
        };
      old.updatedAt = at;
      save(items);
      return {
        ok: true,
        changed: true,
        item: old,
        count: items.length,
        answer: `Updated: ${say(old)}.`,
      };
    }
    if (items.length >= MAX_ITEMS)
      return { ok: false, error: `The list holds ${MAX_ITEMS} titles. Remove some first.` };
    const item = {
      title,
      kind: input.kind || "book",
      status: input.status || "want",
      ...(input.by ? { by: String(input.by).trim() } : {}),
      ...(input.note ? { note: String(input.note).trim() } : {}),
      addedAt: at,
    };
    items.push(item);
    save(items);
    return {
      ok: true,
      changed: true,
      item,
      count: items.length,
      answer: `Added to your list: ${say(item)}.`,
    };
  }

  function list(input) {
    if (!file) return noRoot;
    const items = load();
    const rows = items.filter(
      (row) =>
        (!input.kind || row.kind === input.kind) && (!input.status || row.status === input.status),
    );
    const order = { now: 0, want: 1, done: 2 };
    rows.sort(
      (a, b) =>
        (order[a.status] ?? 1) - (order[b.status] ?? 1) ||
        String(b.addedAt || "").localeCompare(String(a.addedAt || "")),
    );
    const shown = rows.slice(0, 200);
    return {
      ok: true,
      total: items.length,
      count: rows.length,
      items: shown,
      answer: rows.length
        ? `On your list: ${shown.slice(0, 15).map(say).join("; ")}${rows.length > 15 ? `; and ${rows.length - 15} more` : ""}.`
        : items.length
          ? "Nothing on your list fits that."
          : 'Your list is empty. Say "add Godan to my reading list" to start it.',
    };
  }

  function remove(input) {
    if (!file) return noRoot;
    const wanted = fold(input.title);
    if (!wanted) return { ok: false, error: "Which title should go?" };
    const items = load();
    const pool = items.filter((row) => !input.kind || row.kind === input.kind);
    let hits = pool.filter((row) => fold(row.title) === wanted);
    if (!hits.length) hits = pool.filter((row) => ` ${fold(row.title)} `.includes(` ${wanted} `));
    if (!hits.length)
      return {
        ok: false,
        notFound: true,
        error: `"${String(input.title).trim()}" is not on your list.`,
      };
    if (hits.length > 1)
      return {
        ok: false,
        matches: hits.map((row) => ({ title: row.title, kind: row.kind })),
        error: `More than one title fits: ${hits
          .slice(0, 8)
          .map((row) => `${row.title} (${row.kind})`)
          .join(", ")}. Say which one, or whether it is a book, a show or a film.`,
      };
    if (input.probe) return { ok: true, probe: true, would: "remove", title: hits[0].title };
    save(items.filter((row) => row !== hits[0]));
    return {
      ok: true,
      removed: hits[0],
      count: items.length - 1,
      answer: `Removed ${hits[0].title} from your list.`,
    };
  }

  return { add, list, remove };
}

module.exports = { createShelf };
