// FRIDAY · tools/devices/devices-hub · Devices
//
// Find phones, Bluetooth and same-WiFi devices; open apps, tap, send files, play media and cast (each off and asks).
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Devices";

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

// Every action runs in the kernel (kernel/devices_*.py). Listing is read-only; acting on a device is approved first.
const ACTIONS = {
  android_list: kernel("android.list"),
  bluetooth_list: kernel("bluetooth.list"),
  bluetooth_scan: kernel("bluetooth.scan"),
  network_discover: kernel("network.discover"),
  android_open_app: kernel("android.open_app"),
  android_input: kernel("android.input"),
  android_transfer: kernel("android.transfer"),
  android_mirror: kernel("android.mirror"),
  bluetooth_media: kernel("bluetooth.media"),
  bluetooth_send_file: kernel("bluetooth.send_file"),
  cast: kernel("network.cast"),
};

/** Keys the desktop adds at run time; the kernel never needs them. */
const RUNTIME_KEYS = new Set(["root", "probe", "previous", "prompt"]);

/** The kernel reads the gesture as `action`; here `action` is the toolkit's own dispatch key. */
const kernelArgs = {
  android_input: ({ gesture, ...input }) => ({
    ...Object.fromEntries(Object.entries(input).filter(([key]) => !RUNTIME_KEYS.has(key))),
    action: gesture,
  }),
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

module.exports = { run, actions: Object.keys(ACTIONS), kernelArgs };
