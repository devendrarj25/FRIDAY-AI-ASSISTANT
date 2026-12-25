// FRIDAY · tools/browser/browser-pilot · lib/web-live-open (was tools/browser/web-live-open)
//
// Delegates to browser-live.command when mounted, else browser.open().
const path = require("node:path");
const { readPublic } = require("../../web/lib/public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ url } = {}, ctx = {}) {
  const live = require(path.join(ELECTRON, "browser-live.cjs"));
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  const state = live.getLive();
  if (state && state.mounted) {
    return readPublic(url, ctx, async (target) => {
      try {
        return await live.command({ action: "navigate", url: target }, 8000);
      } catch (error) {
        return { ok: false, url: target, error: String(error.message || error) };
      }
    });
  }
  const page = await readPublic(url, ctx, (target, guard) =>
    browser.open(target, { ...guard, render: false }),
  );
  if (page.blocked) return page;
  return {
    ...page,
    via: "headless",
    note: "FRIDAY Browser section is not open — read the page headlessly instead.",
  };
}

module.exports = { run };
