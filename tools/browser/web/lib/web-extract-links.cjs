// FRIDAY · tools/browser/web · lib/web-extract-links (was tools/browser/web-extract-links)
//
// Delegates to electron/browser.cjs open(); returns links only.
const path = require("node:path");
const { readPublic } = require("./public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ url } = {}, ctx = {}) {
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  const page = await readPublic(url, ctx, (target, guard) =>
    browser.open(target, { ...guard, maxChars: 4000 }),
  );
  return {
    ok: Boolean(page.ok),
    url: page.url || url,
    title: page.title || null,
    links: Array.isArray(page.links) ? page.links : [],
    ...(page.error ? { error: page.error } : {}),
    ...(page.blocked ? { blocked: true } : {}),
  };
}

module.exports = { run };
