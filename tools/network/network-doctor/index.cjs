// FRIDAY · tools/network/network-doctor · Network Doctor
//
// Check the connection, local addresses, DNS, TLS, HTTP and a TCP port; a capped connect-only port check stays off.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Network Doctor";

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

const ACTIONS = {
  diagnostics: pass("network-diagnostics"),
  snapshot: pass("net-snapshot"),
  local_ip: async (input) => {
    const [ip, adapters] = await Promise.all([
      lib("ip-local").run(input),
      lib("local-adapters").run(input),
    ]);
    return {
      ok: Boolean(ip && ip.ok),
      lan: ip ? ip.lan : null,
      addresses: ip ? ip.addresses : [],
      count: adapters ? adapters.count : 0,
      adapters: adapters ? adapters.adapters : [],
    };
  },
  dns: pass("dns-lookup"),
  tls: pass("tls-info"),
  http_head: pass("http-head"),
  tcp_check: pass("tcp-check"),
  url_parts: pass("url-parts"),
  port_check: pass("port-scan"),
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
