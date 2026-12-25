// FRIDAY · tools/text/text-toolkit · Text Toolkit
//
// Encode, decode, slug, wrap, sort, diff, count, extract and hash text, all in memory.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Text Toolkit";
const crypto = require("node:crypto");

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

/** Pick the handler by one input (codec, op, kind…). A value is a ./lib name, [name, fixed] or [handler]. */
const byKey = (key, table, fallback) => (input) => {
  const choice = String(input[key] ?? fallback ?? "");
  const target = Object.prototype.hasOwnProperty.call(table, choice) ? table[choice] : null;
  if (!target)
    return { ok: false, error: `${key} must be one of: ${Object.keys(table).join(", ")}.` };
  const [name, fixed] = Array.isArray(target) ? target : [target, {}];
  return typeof name === "function" ? name(input) : pass(name, fixed)(input);
};

const ACTIONS = {
  encode: byKey("codec", {
    base64: "base64-encode",
    hex: "hex-encode",
    url: "url-encode",
    html: ["html-entities", { mode: "encode" }],
    json: "json-escape",
  }),
  decode: byKey("codec", {
    base64: "base64-decode",
    hex: "hex-decode",
    url: "url-decode",
    html: ["html-entities", { mode: "decode" }],
  }),
  case: pass("case-fold"),
  slug: pass("slugify-text"),
  wrap: pass("wrap-text"),
  lines: byKey("op", {
    sort: "line-sort",
    unique: "unique-lines",
    split: "split-lines",
    join: "join-lines",
    prefix: "prefix-lines",
  }),
  diff: pass("diff-lines"),
  extract: byKey("kind", {
    emails: "extract-emails",
    urls: "extract-urls",
    numbers: "extract-numbers",
  }),
  count: byKey("kind", { words: "word-count", frequency: "word-frequency" }, "words"),
  strip: byKey("kind", {
    markdown: "markdown-strip",
    html: [(input) => lib("html-strip").run({ html: input.html ?? input.text })],
  }),
  template: pass("template-fill"),
  query_parse: pass("query-parse"),
  hash: (input) => {
    const algorithm = String(input.algorithm || "sha256");
    if (!["sha256", "sha1", "md5"].includes(algorithm)) {
      return { ok: false, error: "algorithm must be one of: sha256, sha1, md5." };
    }
    if (algorithm === "sha256") return lib("text-hash").run(input);
    if (input.text == null) return { ok: false, error: "Text is required." };
    const digest = crypto.createHash(algorithm).update(String(input.text), "utf8").digest("hex");
    return {
      ok: true,
      algorithm,
      [algorithm]: digest,
      bytes: Buffer.byteLength(String(input.text)),
    };
  },
};

/** run({ action, ...params }) — one toolkit, many actions. */
async function run(input = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${Object.keys(ACTIONS).join(", ")}.`,
    };
  }
  try {
    return await ACTIONS[name](params);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
