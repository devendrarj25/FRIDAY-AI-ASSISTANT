// FRIDAY · tools/time/holidays · Holidays
//
// Public holidays of India (by state, in Hindi and other languages) and about 250 other countries and territories,
// stock exchange holidays, long weekends and working-day maths, all offline. The calendar is the `holidays` package
// (MIT) in FRIDAY's own Python, asked through the fixed helper py/holidays_tool.py; this file passes what the helper
// cannot know: the owner's date in his time zone, and his home city so his state is the default.
const path = require("node:path");

const TITLE = "Holidays";
const { createNet, depsFromCtx } = require("../../knowledge/knowledge/lib/net.cjs");
const { zoneOf, localParts } = require("../../knowledge/knowledge/lib/geo.cjs");
const SCRIPT = path.join(__dirname, "py", "holidays_tool.py");
const ACTIONS = Object.freeze(Object.keys(require("./tool.json").actions));
const ATTRIBUTION = "Holiday data: the holidays package by vacanza (MIT), worked out on this PC";

/** run({ action, ...params }, ctx) — one toolkit, many actions. */
async function run(input = {}, ctx = {}) {
  const {
    action,
    root: _root,
    probe: _probe,
    ...params
  } = input && typeof input === "object" ? input : {};
  const name = String(action || "");
  if (!ACTIONS.includes(name)) {
    return {
      ok: false,
      error: `Unknown action "${name}". ${TITLE} actions: ${ACTIONS.join(", ")}.`,
    };
  }
  try {
    const deps = depsFromCtx(input, ctx || {}, {});
    const net = deps.net || createNet({ ...deps, toolkit: "holidays" });
    const now = typeof deps.now === "function" ? deps.now() : Date.now();
    const setting = async (key) => {
      try {
        return (deps.settings && (await deps.settings.get(key))) || "";
      } catch {
        return "";
      }
    };
    const result = await net.runPython(
      SCRIPT,
      {
        ...params,
        op: name,
        today: localParts(now, await zoneOf(deps)).date,
        home: String(await setting("homeCity")).slice(0, 120),
      },
      { timeoutMs: 30_000 },
    );
    return result && result.ok ? { ...result, attribution: ATTRIBUTION } : result;
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: [...ACTIONS], SCRIPT };
