// FRIDAY · tools/time/reminders · Reminders & Calendar
//
// List, add and finish reminders on the personal desk; read events out of an .ics calendar.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Reminders & Calendar";

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input) =>
    lib(name).run({ ...input, ...fixed });

const ACTIONS = {
  list: pass("reminder-tool", { action: "list" }),
  due: pass("reminder-tool", { action: "due" }),
  read_ics: pass("ics-events"),
  add: pass("reminder-tool", { action: "add" }),
  // The desk stops showing a finished reminder; its record stays, so nothing is lost.
  remove: pass("reminder-tool", { action: "done" }),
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
