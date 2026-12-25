// FRIDAY · tools/browser/browser-pilot · Browser Pilot
//
// Open and screenshot pages in FRIDAY's own browser, act on a page, and read browser bookmarks and history (asks first).
// One toolkit, many actions: tool.json declares each action (risk, default, params); run() dispatches on
// `action`. The moved single-purpose tools live in ./lib; their old ids stay as aliases in tool.json.

const TITLE = "Browser Pilot";

const lib = (name) => require(`./lib/${name}.cjs`);

/** Run a moved single-purpose tool from ./lib, with fixed inputs on top. */
const pass =
  (name, fixed = {}) =>
  (input, ctx) =>
    lib(name).run({ ...input, ...fixed }, ctx);

const ACTIONS = {
  open: pass("web-open"),
  live_open: pass("web-live-open"),
  screenshot: pass("web-screenshot"),
  // `step` is the page action (read, click, type…); `action` is the toolkit's own dispatch key.
  interact: ({ step, ...input }) => lib("web-interact").run({ ...input, action: step }),
  bookmarks: pass("web-bookmarks"),
  history: pass("web-history"),
  cookie_count: pass("web-cookie-count"),
  cookie_dump: pass("cookie-dump"),
};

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
  try {
    return await ACTIONS[name](params, ctx);
  } catch (error) {
    return { ok: false, action: name, error: String((error && error.message) || error) };
  }
}

module.exports = { run, actions: Object.keys(ACTIONS) };
