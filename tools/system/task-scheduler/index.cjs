// FRIDAY · tools/system/task-scheduler · Task Scheduler
//
// Reads every scheduled task on this PC (list, one task's triggers and actions, its run history). Changes are
// confined to the \FRIDAY\ folder: enable and disable ask, delete asks, run now is exec and off, and create is
// sensitive (off and pinned): it can only open a document with its default app or start FRIDAY with
// --run-workflow <id>, never a free-form command. The work runs in ./ps/sched.ps1 through the shared runtime.

const TITLE = "Task Scheduler";
const fs = require("node:fs");
const path = require("node:path");
const s = require("./lib/parse-sched.cjs");

const ELECTRON = path.join(__dirname, "..", "..", "..", "electron");

const runtime = (ctx) =>
  (ctx && ctx.deps && ctx.deps.runtime) ||
  (ctx && ctx.runtime) ||
  require(path.join(ELECTRON, "toolkit-runtime.cjs"));
const platformOf = (ctx) => (ctx && ctx.deps && ctx.deps.platform) || process.platform;
const exists = (ctx) => (ctx && ctx.deps && ctx.deps.exists) || ((p) => fs.existsSync(p));

/** The installed FRIDAY.exe, or null in a dev run (electron.exe would not load the app from a task). */
function fridayExe(ctx) {
  if (ctx && ctx.deps && "fridayExe" in ctx.deps) return ctx.deps.fridayExe;
  try {
    const electron = require("electron");
    if (electron && typeof electron === "object" && electron.app && electron.app.isPackaged)
      return process.execPath;
  } catch {
    /* not inside the desktop app */
  }
  return null;
}

/** The installed workflow a task would start: `{ ok, id }`, or an error when it is not there or is off. */
async function installedWorkflow(ctx, input, wanted) {
  let items;
  if (ctx && ctx.deps && ctx.deps.workflows) items = ctx.deps.workflows;
  else {
    const { resolveResourceDir } = require(path.join(ELECTRON, "resource-paths.cjs"));
    const shipped = resolveResourceDir("workflows");
    const listed = await require(path.join(ELECTRON, "capabilities.cjs")).listAsync({
      appRoot: shipped ? path.dirname(shipped) : null,
      workspaceRoot: input.root || (ctx && ctx.root) || null,
    });
    items = listed.items;
  }
  // The same lookup FRIDAY does when the task starts it, so a task that is made is one that can run.
  return require(path.join(ELECTRON, "workflow-launch.cjs")).findWorkflow(items, wanted);
}

async function ps(ctx, params, timeoutMs = 30000) {
  const res = await runtime(ctx).runPowerShell(path.join(__dirname, "ps", "sched.ps1"), params, {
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

const withResult = (row) =>
  row && typeof row === "object" ? { ...row, lastResult: s.resultWords(row.lastResult) } : row;

/** enable, disable, run, delete: always a task in \FRIDAY\. */
const change = (op, verb) => async (input, ctx) => {
  const task = s.fridayTask(input.name);
  if (!task.ok) return task;
  if (platformOf(ctx) !== "win32") return { ok: false, unsupported: true, error: "Windows only." };
  if (input.probe) return { ok: true, probe: true, would: verb, task: task.full };
  const out = await ps(ctx, { op, name: task.name });
  return out.ok ? withResult(out) : out;
};

const ACTIONS = {
  tasks: async (input, ctx) => {
    const folder = s.readFolder(input.folder);
    if (!folder.ok) return folder;
    const out = await ps(ctx, { op: "tasks", folder: folder.folder }, 60000);
    if (!out.ok) return out;
    const state = String(input.state || "all").toLowerCase();
    const tasks = (out.tasks || [])
      .filter((t) => state === "all" || String(t.state || "").toLowerCase() === state)
      .map(withResult);
    return { ok: true, count: tasks.length, tasks: tasks.slice(0, 500) };
  },
  task: async (input, ctx) => {
    const where = s.readTask(input.name, input.folder);
    if (!where.ok) return where;
    const out = await ps(ctx, { op: "task", name: where.name, folder: where.folder });
    if (!out.ok) return out;
    const { xml, ...row } = out;
    return { ...withResult(row), ...s.parseTaskXml(xml) };
  },
  history: async (input, ctx) => {
    const where = s.readTask(input.name, input.folder);
    if (!where.ok) return where;
    const limit = Math.max(1, Math.min(200, Number(input.limit) || 20));
    const out = await ps(ctx, { op: "history", name: where.name, folder: where.folder, limit });
    if (!out.ok) return out;
    if (!out.enabled)
      return {
        ok: true,
        enabled: false,
        events: [],
        note: "Task history is off on this PC (Task Scheduler > Enable All Tasks History turns it on).",
      };
    return { ok: true, enabled: true, task: where.folder + where.name, events: out.events || [] };
  },
  enable: change("enable", "enable"),
  disable: change("disable", "disable"),
  run_now: change("run", "run now"),
  delete: change("delete", "delete"),
  create: async (input, ctx) => {
    const checked = s.checkCreate(input, { exists: exists(ctx), isWindows: true });
    if (!checked.ok) return checked;
    if (platformOf(ctx) !== "win32")
      return { ok: false, unsupported: true, error: "Windows only." };
    let exe = null;
    if (checked.kind === "run_friday_workflow") {
      const workflow = await installedWorkflow(ctx, input, checked.target);
      if (!workflow.ok)
        return {
          ok: false,
          error: `${workflow.error} The task was not created; see the Workflows page for what is installed and on.`,
        };
      exe = fridayExe(ctx);
      if (!exe)
        return {
          ok: false,
          error: "A workflow task runs the installed FRIDAY app; this is not the installed app.",
        };
    }
    if (input.probe)
      return {
        ok: true,
        probe: true,
        would: "create",
        task: checked.full,
        trigger: checked.trigger,
      };
    const out = await ps(ctx, {
      op: "create",
      name: checked.name,
      trigger: checked.trigger,
      at: checked.at,
      day: checked.day,
      kind: checked.kind,
      target: checked.target,
      exe,
    });
    return out.ok
      ? {
          ...withResult(out),
          note: "It also runs on battery, and as soon as possible after a missed time.",
        }
      : out;
  },
};

/** These check their input (and the \FRIDAY\ confinement) before the platform, so a refusal reads the same anywhere. */
const SELF_GUARDED = new Set(["enable", "disable", "run_now", "delete", "create"]);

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
