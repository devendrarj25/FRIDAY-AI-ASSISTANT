// FRIDAY · tools/system/task-manager · Processes, Services & Startup
//
// Task Manager depth for FRIDAY: the busiest programs, one process in detail, the process tree, this PC's own
// listening ports, services, startup apps and who holds a file open. Turning a startup app on or off asks.
// Ending a process and starting, stopping or restarting a service are exec and off; core Windows processes,
// the desktop shell (unless asked by name) and FRIDAY's own tree are refused whatever the switch says. The work
// runs in ./ps/procs.ps1 through the shared toolkit runtime; services go through the administrator prompt.

const TITLE = "Processes, Services & Startup";
const path = require("node:path");
const p = require("./lib/parse-procs.cjs");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const selfPid = (ctx) => (ctx && ctx.deps && ctx.deps.selfPid) || process.pid;

/** Run a command with the owner's administrator (UAC) approval: toolchain.runElevated. */
const elevated = (ctx) =>
  (ctx && ctx.deps && ctx.deps.elevated) ||
  ((cmd, args) => require(path.join(ELECTRON, "toolchain.cjs")).runElevated(cmd, args));

async function ps(ctx, params, timeoutMs = 30000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", "procs.ps1"), params, {
    timeoutMs,
  });
  if (res && res.json && typeof res.json === "object") return res.json;
  // The runtime answers with the helper's own JSON object ({ ok, ... }).
  if (res && typeof res === "object" && typeof res.ok === "boolean" && !("stdout" in res))
    return res;
  const text = String((res && (res.stdout ?? res.output)) || "").trim();
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object") return value;
  } catch {
    /* not JSON: report what PowerShell said */
  }
  return {
    ok: false,
    error: String((res && res.error) || text || "PowerShell gave no answer.").slice(0, 400),
  };
}

const pidOf = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

async function processList(ctx) {
  const out = await ps(ctx, { op: "list" });
  return out.ok ? out.processes || [] : null;
}

/** Services by name: validated, never a protected one for stop and restart. */
function checkService(name, { stopping = false } = {}) {
  const value = String(name || "");
  if (!p.SERVICE_NAME.test(value))
    return { ok: false, error: "Give the service's key name (letters, digits, _ . - only)." };
  if (stopping && p.PROTECTED_SERVICES.includes(value.toLowerCase()))
    return {
      ok: false,
      refused: true,
      error: `${value} keeps Windows running or safe; FRIDAY does not stop it.`,
    };
  return null;
}

async function serviceChange(input, ctx, verb) {
  const bad = checkService(input.name, { stopping: verb !== "start" });
  if (bad) return bad;
  if (platformOf(ctx) !== "win32") return { ok: false, unsupported: true, error: "Windows only." };
  const before = await ps(ctx, { op: "service", name: input.name });
  if (!before.ok) return before;
  if (input.probe)
    return {
      ok: true,
      probe: true,
      would: `${verb} service`,
      name: before.name,
      state: before.state,
    };
  const run = elevated(ctx);
  const answer =
    verb === "restart"
      ? await run("powershell", [
          "-NoProfile",
          "-Command",
          "Restart-Service",
          "-Name",
          before.name,
          "-Force",
        ])
      : await run("sc.exe", [verb === "start" ? "start" : "stop", before.name]);
  if (!answer || !answer.ok)
    return {
      ok: false,
      name: before.name,
      error: (answer && answer.error) || `Could not ${verb} the service.`,
    };
  // sc.exe only asks; the service itself takes a moment, so its state is read until it is there or 10 s have passed.
  const wanted = verb === "stop" ? "stopped" : "running";
  const wait =
    (ctx && ctx.deps && ctx.deps.wait) || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let after = null;
  for (const ms of [1000, 1500, 2500, 5000]) {
    await wait(ms);
    after = await ps(ctx, { op: "service", name: before.name });
    if (after.ok && String(after.state || "").toLowerCase() === wanted) break;
  }
  const state = after && after.ok ? after.state : null;
  const base = { name: before.name, previous: before.state, state };
  if (String(state || "").toLowerCase() === wanted) return { ok: true, ...base };
  return {
    ok: false,
    ...base,
    error: state
      ? `Windows took the request, but ${before.name} is ${state.toLowerCase()}, not ${wanted}.`
      : `Windows took the request, but ${before.name} could not be read again.`,
  };
}

async function startupToggle(input, ctx, enable) {
  const name = String(input.name || "").trim();
  if (!name) return { ok: false, error: "Name the startup entry." };
  if (platformOf(ctx) !== "win32") return { ok: false, unsupported: true, error: "Windows only." };
  const listed = await ps(ctx, { op: "startup" });
  if (!listed.ok) return listed;
  const matches = (listed.entries || []).filter(
    (entry) => entry.name.toLowerCase() === name.toLowerCase(),
  );
  if (!matches.length)
    return {
      ok: false,
      error: `No startup entry is named "${name}". Entries: ${(listed.entries || []).map((e) => e.name).join(", ")}.`,
    };
  // The same name can sit in a per-user and an all-users place: the per-user one needs no administrator.
  const entry =
    matches.find(
      (row) => p.STARTUP_TARGET[row.location] && !p.STARTUP_TARGET[row.location].admin,
    ) || matches[0];
  const target = p.STARTUP_TARGET[entry.location];
  if (!target) return { ok: false, error: "That startup entry cannot be switched here." };
  if (target.admin)
    return {
      ok: false,
      needsAdmin: true,
      error:
        "This entry starts for every user of this PC; switching it needs administrator rights (Task Manager > Startup apps).",
    };
  if (input.probe)
    return { ok: true, probe: true, would: enable ? "enable" : "disable", name: entry.name };
  const out = await ps(ctx, {
    op: "startup_set",
    hive: target.hive,
    sub: target.sub,
    name: entry.name,
    bytes: p.approvedBytes(enable),
  });
  if (!out.ok) return out;
  return {
    ok: true,
    name: entry.name,
    enabled: enable,
    wasEnabled: p.startupEnabled(out.previous),
    previousBytes: out.previous,
    note: "Takes effect at the next sign-in.",
  };
}

const ACTIONS = {
  top: async (input, ctx) => {
    const by = input.by === "memory" ? "memory" : "cpu";
    const limit = Math.max(1, Math.min(50, Number(input.limit) || 15));
    const sample = await ps(ctx, { op: "sample" }, 45000);
    if (!sample.ok) return sample;
    return { ok: true, by, processes: p.computeTop(sample, by, limit) };
  },
  find: async (input, ctx) => {
    const needle = String(input.name || "")
      .trim()
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (!needle) return { ok: false, error: "Give a program name to look for." };
    const list = await processList(ctx);
    if (!list) return { ok: false, error: "Could not read the process list." };
    const hits = list
      .filter((proc) =>
        String(proc.name || "")
          .toLowerCase()
          .includes(needle),
      )
      .map((proc) => ({
        pid: proc.pid,
        name: proc.name,
        memoryMB: Math.round((Number(proc.ws) || 0) / 1048576),
      }));
    return {
      ok: true,
      query: needle,
      running: hits.length > 0,
      count: hits.length,
      processes: hits.slice(0, 100),
    };
  },
  details: async (input, ctx) => {
    const pid = pidOf(input.pid);
    if (pid == null) return { ok: false, error: "pid must be a process id." };
    const out = await ps(ctx, { op: "details", pid });
    if (!out.ok) return out;
    return {
      ...out,
      commandLine: p.redactCommandLine(out.commandLine),
      memoryMB: out.ws != null ? Math.round(Number(out.ws) / 1048576) : null,
      ws: undefined,
    };
  },
  tree: async (input, ctx) => {
    const list = await processList(ctx);
    if (!list) return { ok: false, error: "Could not read the process list." };
    const root = input.pid == null ? null : pidOf(input.pid);
    const tree = p.buildTree(list, root, root == null ? 3 : 8);
    if (root != null && !tree.length) return { ok: false, error: `No process has id ${root}.` };
    return { ok: true, count: list.length, tree };
  },
  ports: async (input, ctx) => {
    const out = await ps(ctx, { op: "ports" });
    if (!out.ok) return out;
    const pid = input.pid == null ? null : pidOf(input.pid);
    const endpoints = (out.endpoints || [])
      .filter((row) => pid == null || row.pid === pid)
      .sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
    return {
      ok: true,
      count: endpoints.length,
      endpoints,
      note: "This PC's own listeners only; nothing is scanned.",
    };
  },
  services: async (input, ctx) => {
    const out = await ps(ctx, { op: "services" });
    if (!out.ok) return out;
    const state = ["running", "stopped", "all"].includes(input.state) ? input.state : "all";
    const services = p.filterServices(out.services, { filter: input.filter, state });
    return { ok: true, count: services.length, services: services.slice(0, 400) };
  },
  service: async (input, ctx) => {
    const bad = checkService(input.name);
    if (bad) return bad;
    const out = await ps(ctx, { op: "service", name: input.name });
    return out.ok ? { ...out, path: p.redactCommandLine(out.path) } : out;
  },
  startup_apps: async (input, ctx) => {
    const out = await ps(ctx, { op: "startup" });
    if (!out.ok) return out;
    const entries = p.startupRows(out.entries);
    return { ok: true, count: entries.length, entries };
  },
  startup_disable: (input, ctx) => startupToggle(input, ctx, false),
  startup_enable: (input, ctx) => startupToggle(input, ctx, true),
  file_locks: async (input, ctx) => {
    const target = String(input.path || "").trim();
    if (!target) return { ok: false, error: "Give the file's path." };
    const full = path.isAbsolute(target)
      ? target
      : path.join(String(input.root || process.cwd()), target);
    const out = await ps(ctx, { op: "locks", path: full });
    if (!out.ok) return out;
    const holders = (out.holders || []).map((row) => ({
      pid: row.pid,
      app: row.app,
      service: row.service || null,
      type: p.RM_TYPE[row.type] || "unknown",
    }));
    return { ok: true, path: full, locked: holders.length > 0, holders };
  },
  kill: async (input, ctx) => {
    const pid = input.pid == null ? null : pidOf(input.pid);
    const name = String(input.name || "").trim();
    if (pid == null && !name) return { ok: false, error: "Give a pid or a program name." };
    if (pid != null) {
      const early = p.protectedReason({ pid, name: "" });
      if (early)
        return { ok: false, refused: true, error: `FRIDAY does not end that process: ${early}.` };
    }
    if (name) {
      const early = p.protectedReason({ pid: -1, name }, { allowShell: Boolean(input.allowShell) });
      if (early)
        return { ok: false, refused: true, error: `FRIDAY does not end that process: ${early}.` };
    }
    if (platformOf(ctx) !== "win32")
      return { ok: false, unsupported: true, error: "Windows only." };
    const list = await processList(ctx);
    if (!list) return { ok: false, error: "Could not read the process list." };
    const own = p.ownTree(list, selfPid(ctx));
    const wanted = name.toLowerCase().replace(/\.exe$/, "");
    const targets = list.filter((proc) =>
      pid != null
        ? proc.pid === pid
        : String(proc.name || "")
            .toLowerCase()
            .replace(/\.exe$/, "") === wanted,
    );
    if (!targets.length)
      return {
        ok: false,
        error: pid != null ? `No process has id ${pid}.` : `No program named ${name} is running.`,
      };
    for (const proc of targets) {
      const why = p.protectedReason(proc, { own, allowShell: Boolean(input.allowShell) });
      if (why)
        return {
          ok: false,
          refused: true,
          error: `FRIDAY does not end ${proc.name} (${proc.pid}): ${why}.`,
        };
    }
    const pids = targets.map((proc) => proc.pid);
    if (input.probe) return { ok: true, probe: true, would: "end", pids };
    const out = await ps(ctx, { op: "stop", pids, force: Boolean(input.force) });
    if (!out.ok) return out;
    const results = out.results || [];
    const left = results.filter((row) => !row.stopped);
    if (results.length && !left.length) return { ok: true, results };
    // One still open is not "ended", even when others with the same name are.
    const why = left.map((row) => row.error).find(Boolean);
    return {
      ok: false,
      results,
      error: !results.length
        ? "Windows did not say what happened to it."
        : `${left.length === results.length ? "It is still running" : `${left.length} of ${results.length} are still running`}: ${
            why ||
            "it may be asking to save. Look at its window, or ask again with force to end it."
          }`,
    };
  },
  service_start: (input, ctx) => serviceChange(input, ctx, "start"),
  service_stop: (input, ctx) => serviceChange(input, ctx, "stop"),
  service_restart: (input, ctx) => serviceChange(input, ctx, "restart"),
};

/** These validate their own input before the platform check, so a refusal reads the same on every OS. */
const SELF_GUARDED = new Set([
  "kill",
  "service_start",
  "service_stop",
  "service_restart",
  "startup_disable",
  "startup_enable",
]);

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
  if (!SELF_GUARDED.has(name) && platformOf(ctx) !== "win32")
    return { ok: false, unsupported: true, action: name, error: "Windows only." };
  try {
    return await ACTIONS[name](params, ctx || {});
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
