// FRIDAY · tools/applications/apps-windows · Apps & Windows
//
// Find where a program is installed; list, start, focus and close windows (each asks first).
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Apps & Windows";

const lib = (name) => require(`./lib/${name}.cjs`);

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
  which: (input) => {
    const app = input.app ?? input.cmd;
    if (!app) return { ok: false, error: "Name the program to look for (app)." };
    return lib("which-app").run({ app });
  },
  list_windows: kernel("app.list_windows"),
  launch: kernel("app.launch"),
  focus: kernel("app.focus"),
  close: kernel("app.close"),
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
