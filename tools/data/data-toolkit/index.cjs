// FRIDAY · tools/data/data-toolkit · Data Toolkit
//
// Parse CSV, TSV, NDJSON and JSON; merge and flatten JSON; read a JSON file; query a SQLite file read-only.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Data Toolkit";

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
  csv: byKey("op", {
    parse: "csv-parse",
    headers: "csv-headers",
    count: "csv-row-count",
    to_json: "csv-to-json",
  }),
  tsv_preview: pass("tsv-preview"),
  ndjson_preview: pass("ndjson-preview"),
  json: byKey("op", {
    get: "json-get",
    keys: "json-keys",
    flatten: "json-flatten",
    validate: "json-validate",
    pretty: "json-pretty",
  }),
  json_merge: pass("json-merge"),
  json_file: pass("json-read"),
  sqlite_query: kernel("sqlite.query"),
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
