// FRIDAY · tools/browser/browser-pilot · lib/web-screenshot (was tools/browser/web-screenshot)
//
// Delegates to electron/browser.cjs screenshot().
const path = require("node:path");
const { readPublic } = require("../../web/lib/public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ url } = {}, ctx = {}) {
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  try {
    return await readPublic(url, ctx, (target, guard) => browser.screenshot(target, guard));
  } catch (error) {
    return {
      ok: false,
      url,
      error: String(error.message || error),
    };
  }
}

module.exports = { run };
