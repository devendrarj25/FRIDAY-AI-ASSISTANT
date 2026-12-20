// FRIDAY · tools/automation/desktop-control · Desktop Control
//
// Read the screen and drive the keyboard and mouse; off until you turn each action on, and every call asks.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Desktop Control";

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

// Every action runs in the kernel (kernel/control.py), after the desktop's gate mints the one-time token.
const ACTIONS = {
  read_screen_text: kernel("screen.read_text"),
  perceive_ui: kernel("screen.perceive"),
  type: kernel("input.type"),
  hotkey: kernel("input.hotkey"),
  click: kernel("input.click"),
  scroll: kernel("input.scroll"),
  drag: kernel("input.drag"),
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
