// FRIDAY · tools/time/timers · Timers & Alarms
//
// In-process timers, stopwatches and pomodoro cycles (stopped by Stop everything); alarms persist in the reminder store.
// One toolkit, many actions: tool.json declares each action (risk, default, params, phrases); run() dispatches on
// `action`. The work is done in ./lib; `ctx.services` (from the desktop) and `ctx.deps` (tests) supply its dependencies.

const TITLE = "Timers & Alarms";
const { create } = require("./lib/timers.cjs");
const { depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");

const ACTIONS = Object.freeze(Object.keys(require("./tool.json").actions));

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const { action, ...params } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!ACTIONS.includes(name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${ACTIONS.join(", ")}.`,
    };
  }
  try {
    const impl = create(depsFromCtx(params, ctx || {}, {}));
    return await impl[name](params);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: [...ACTIONS] };
