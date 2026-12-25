// FRIDAY · tools/system/system-monitor · System Monitor
//
// This PC's health, hardware, OS, disk, processes, sensors, security posture and FRIDAY's own inventory.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "System Monitor";
const os = require("node:os");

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

/** Names that look like a secret are never read, whatever the variable holds. */
const SECRET_NAME = /key|token|secret|pass|cred|auth/i;
/** postgres://user:password@host, whatever the variable is called. */
const CREDENTIAL_URL = /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i;

const ACTIONS = {
  overview: async (input) => {
    const [health, monitor] = await Promise.all([
      lib("health-summary").run(input),
      lib("monitor-snapshot")
        .run(input)
        .catch((error) => ({ ok: false, error: String(error.message || error) })),
    ]);
    return {
      ...health,
      ok: Boolean(health && health.ok),
      monitor: monitor && monitor.ok ? monitor.sample : null,
    };
  },
  hardware: async (input) => {
    const cpus = os.cpus() || [];
    const cpu = { count: cpus.length, model: (cpus[0] && cpus[0].model) || null };
    const info = await lib("hardware-info")
      .run(input)
      .catch((error) => ({ ok: false, error: String(error.message || error) }));
    return {
      ok: true,
      cpu,
      hardware: info && info.ok ? info.hardware : null,
      ...(info && !info.ok ? { hardwareError: info.error } : {}),
    };
  },
  os: async (input) => {
    const info = await lib("os-info").run(input);
    const seconds = os.uptime();
    const [one, five, fifteen] = os.loadavg();
    const free = os.freemem();
    const total = os.totalmem();
    const zone = Intl.DateTimeFormat().resolvedOptions();
    return {
      ...info,
      ok: true,
      uptime: {
        seconds,
        label: `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`,
      },
      // Windows has no load average; Node answers three zeros there, which would read as an idle PC.
      ...(process.platform === "win32" ? {} : { load: { one, five, fifteen } }),
      memory: {
        free,
        total,
        freeMiB: Math.round(free / 1048576),
        totalMiB: Math.round(total / 1048576),
      },
      timeZone: zone.timeZone,
      locale: zone.locale,
    };
  },
  disk: (input) => lib("disk-space").run({ ...input, root: input.path || input.root }),
  processes: pass("process-list"),
  sensors: pass("sensors-read"),
  security: byKey("kind", { posture: "security-posture", detect: "security-detect" }),
  env_report: pass("env-report"),
  env_var: (input) => {
    if (SECRET_NAME.test(String(input.name || ""))) {
      return {
        ok: false,
        refused: true,
        name: String(input.name),
        error: "That name looks like a secret; FRIDAY does not read it.",
      };
    }
    return lib("env-get")
      .run(input)
      .then((got) =>
        CREDENTIAL_URL.test(String(got.value || ""))
          ? {
              ok: false,
              refused: true,
              name: got.name,
              error:
                "That variable holds an address with a password in it; FRIDAY does not read it.",
            }
          : got,
      );
  },
  versions: pass("env-versions"),
  friday_inventory: kernel("friday.inventory"),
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
