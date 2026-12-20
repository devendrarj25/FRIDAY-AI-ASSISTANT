// FRIDAY · tools/system/secrets-vault · Secrets Vault
//
// List and check FRIDAY's stored secrets, save or delete one (asks); reading a value is off and owner-only.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Secrets Vault";

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

const ACTIONS = {
  list_ids: pass("credential-vault", { action: "list" }),
  has: pass("credential-vault", { action: "has" }),
  set: async (input) => {
    const result = await lib("credential-vault").run({ ...input, action: "set" });
    // The value is never echoed back.
    const out = { ...(result || {}) };
    delete out.value;
    return out;
  },
  delete: pass("credential-vault", { action: "delete" }),
  get_value: pass("credential-vault", { action: "get" }),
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
