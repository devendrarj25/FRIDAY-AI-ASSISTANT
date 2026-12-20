// FRIDAY · tools/data/database · Database Explorer
//
// SQLite and CSV, read-only by default: list tables, read the schema, sample rows, run one SELECT, explain a query
// plan, and query a CSV file with SQL. Exporting to CSV, creating a database, importing a CSV and running a write
// statement each ask, and a write statement always copies the database first. The work runs in the fixed helper
// py/sqlite_ro.py with the kernel's Python (standard library sqlite3 only). The kernel's own read-only query stays
// the Data Toolkit's sqlite_query action.

const path = require("node:path");
const { createEnv, guarded } = require("./lib/toolkit-env.cjs");

const TITLE = "Database Explorer";
const SCRIPT = path.join(__dirname, "py", "sqlite_ro.py");
const TIMEOUT_MS = 60000;

/** Run one helper operation with the paths already resolved inside the granted folders. */
const helper = (env, payload) => env.runPython(SCRIPT, payload, { timeoutMs: TIMEOUT_MS });

const ACTIONS = {
  tables: (input, env) =>
    guarded(async () => helper(env, { op: "tables", path: await env.readPath(input.path) })),
  schema: (input, env) =>
    guarded(async () =>
      helper(env, { op: "schema", path: await env.readPath(input.path), table: input.table }),
    ),
  sample: (input, env) =>
    guarded(async () =>
      helper(env, {
        op: "sample",
        path: await env.readPath(input.path),
        table: input.table,
        limit: input.limit,
      }),
    ),
  query: (input, env) =>
    guarded(async () =>
      helper(env, {
        op: "query",
        path: await env.readPath(input.path),
        sql: input.sql,
        limit: input.limit,
      }),
    ),
  explain: (input, env) =>
    guarded(async () =>
      helper(env, { op: "explain", path: await env.readPath(input.path), sql: input.sql }),
    ),
  csv_query: (input, env) =>
    guarded(async () =>
      helper(env, { op: "csv_query", csvPath: await env.readPath(input.csvPath), sql: input.sql }),
    ),
  export_csv: (input, env) =>
    guarded(async () => {
      const db = await env.readPath(input.path);
      const out = await env.outputPath(db, {
        suffix: "export",
        ext: "csv",
        ...(input.out ? { out: String(input.out) } : {}),
        overwrite: input.overwrite === true,
      });
      if (env.probe) return { ok: true, probe: true, would: "export_csv", out };
      return helper(env, { op: "export_csv", path: db, sql: input.sql, out });
    }),
  create: (input, env) =>
    guarded(async () => {
      const db = await env.writePath(input.path);
      if (env.probe) return { ok: true, probe: true, would: "create", path: db };
      return helper(env, { op: "create", path: db });
    }),
  import_csv: (input, env) =>
    guarded(async () => {
      const csvPath = await env.readPath(input.csvPath);
      const dbPath = await env.writePath(input.dbPath);
      if (env.probe) return { ok: true, probe: true, would: "import_csv", dbPath };
      return helper(env, {
        op: "import_csv",
        csvPath,
        dbPath,
        table: input.table,
        mode: input.mode || "create",
      });
    }),
  execute: (input, env) =>
    guarded(async () => {
      const db = await env.writePath(input.path);
      if (env.probe)
        return { ok: true, probe: true, would: "execute", path: db, backupFirst: true };
      return helper(env, { op: "execute", path: db, sql: input.sql });
    }),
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
    return await ACTIONS[name](params, createEnv(params, ctx || {}));
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
