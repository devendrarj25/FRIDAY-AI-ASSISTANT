// FRIDAY · tools/math/calc-time · Calculator & Time
//
// Sum, average, round, clamp and percent; dice, coins, random numbers and UUIDs; the time now; parse, format and shift dates; the
// time between two dates.
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Calculator & Time";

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

const ACTIONS = {
  calc: byKey("op", {
    sum: "sum-list",
    average: "average-list",
    round: "round-number",
    clamp: "clamp-number",
    percent: "percent-of",
  }),
  random: byKey("op", { int: "random-int", uuid: "uuid-v4" }),
  dice: (input) => lib("chance").dice(input),
  coin: (input) => lib("chance").coin(input),
  now: byKey(
    "kind",
    { unix: "unix-now", local: "timezone-now", timezone: "timezone-now" },
    "local",
  ),
  date: byKey("op", {
    parse: "parse-iso",
    format: "format-local",
    add_days: "add-days",
    weekday: "weekday-name",
  }),
  between: pass("days-between"),
  duration: pass("duration-ms"),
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
