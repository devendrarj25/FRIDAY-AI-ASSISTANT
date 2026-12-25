// FRIDAY · tools/browser/browser-pilot · lib/web-open (was tools/browser/web-open)
//
// Delegates to electron/browser.cjs open().
const path = require("node:path");
const { readPublic } = require("../../web/lib/public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ url, render = false, maxChars = 20000 } = {}, ctx = {}) {
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  return readPublic(url, ctx, (target, guard) =>
    browser.open(target, {
      ...guard,
      render: Boolean(render),
      maxChars: Number(maxChars) || 20000,
    }),
  );
}

module.exports = { run };
