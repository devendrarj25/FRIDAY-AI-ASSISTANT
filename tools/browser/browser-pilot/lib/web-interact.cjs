// FRIDAY · tools/browser/browser-pilot · lib/web-interact (was tools/browser/web-interact)
//
// Delegates to electron/browser.cjs interact().
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ action, url, selector, text, value } = {}, ctx = {}) {
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  const rt = (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  try {
    return await browser.interact({ action, url, selector, text, value, checkUrl: rt.checkUrl });
  } catch (error) {
    return { ok: false, action, error: String(error.message || error) };
  }
}

module.exports = { run };
