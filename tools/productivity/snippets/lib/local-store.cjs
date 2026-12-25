// FRIDAY · tools/productivity/snippets · lib/local-store
//
// One small JSON file in the workspace's memory folder for the desk toolkits that keep the owner's own rows (snippets,
// contacts, the UPI id, study cards). It is written whole through electron/safe-write.cjs (temporary file, flush,
// rename, the last good body kept as .bak). A file that exists but cannot be read is never replaced by an empty one:
// the action stops and says so. Every read-change-write is synchronous, so two calls cannot interleave.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { electronModule } = require("../../../knowledge/knowledge/lib/net.cjs");

function createStore({ root, file, what, empty }) {
  const target = () => {
    if (!root || !path.isAbsolute(String(root)))
      throw new Error("No FRIDAY folder is selected, so there is nowhere to keep this.");
    return path.join(String(root), "memory", file);
  };
  const safe = () => electronModule("safe-write.cjs");

  function read() {
    const at = target();
    const wanted = empty();
    if (!fs.existsSync(at) && !fs.existsSync(`${at}.bak`)) return wanted;
    const { value } = safe().readJsonSafe(at, null);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`The saved ${what} in memory/${file} cannot be read. It was left as it is.`);
    // A key an older file does not have starts empty; a list that is no list is damage, not data.
    for (const [key, start] of Object.entries(wanted)) {
      if (value[key] === undefined) value[key] = start;
      else if (Array.isArray(start) !== Array.isArray(value[key]))
        throw new Error(
          `The saved ${what} in memory/${file} cannot be read. It was left as it is.`,
        );
    }
    return value;
  }

  function write(state) {
    const at = target();
    fs.mkdirSync(path.dirname(at), { recursive: true });
    safe().writeJsonSafe(at, state, 1);
  }

  /** `change(state)` edits the state in place and returns the answer; it is saved unless the answer is `ok:false`. */
  function update(change) {
    const state = read();
    const answer = change(state);
    if (answer && typeof answer.then === "function")
      throw new Error("A change to a saved list must finish in one step.");
    if (!answer || answer.ok !== false) write(state);
    return answer;
  }

  return { read, update, where: `memory/${file}` };
}

const newId = (prefix) => `${prefix}-${crypto.randomBytes(6).toString("hex")}`;

/** Text compared as people mean it: case, accents of width and repeated spaces do not matter. */
const same = (text) =>
  String(text == null ? "" : text)
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en");

/** One row by id, exact name, or words in it: `{ row }`, or an answer that says why not (with the choices). */
function pickOne(rows, wanted, { name, what }) {
  const want = same(wanted);
  if (!want) return { answer: { ok: false, error: `Say which ${what}.` } };
  const byId = rows.find((row) => row.id === String(wanted).trim());
  if (byId) return { row: byId };
  const exact = rows.filter((row) => same(name(row)) === want);
  const words = want.split(" ");
  const found = exact.length
    ? exact
    : rows.filter((row) => {
        const hay = same(name(row));
        return words.every((word) => hay.includes(word));
      });
  if (found.length === 1) return { row: found[0] };
  if (!found.length)
    return { answer: { ok: false, notFound: true, error: `No ${what} matches “${wanted}”.` } };
  const choices = found.slice(0, 10).map((row) => ({ id: row.id, name: name(row) }));
  return {
    answer: {
      ok: false,
      needsChoice: true,
      choices,
      error: `${found.length} match “${wanted}”: ${choices.map((c) => `${c.name} (${c.id})`).join("; ")}. Say which one.`,
    },
  };
}

/** The shared shape of an index.cjs: unknown actions refused, errors answered, never thrown. */
function toolkit(title, names, create, depsFrom) {
  return async function run(input = {}, ctx = {}) {
    const { action, ...params } = input && typeof input === "object" ? input : {};
    const name = String(action || "");
    if (!names.includes(name))
      return {
        ok: false,
        error: `Unknown action "${name}". ${title} actions: ${names.join(", ")}.`,
      };
    try {
      return await create(depsFrom(params, ctx || {}, {}))[name](params);
    } catch (error) {
      return { ok: false, action: name, error: String((error && error.message) || error) };
    }
  };
}

module.exports = { createStore, newId, same, pickOne, toolkit };
