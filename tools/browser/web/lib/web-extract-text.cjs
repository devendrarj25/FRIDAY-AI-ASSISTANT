// FRIDAY · tools/browser/web · lib/web-extract-text (was tools/browser/web-extract-text)
//
// Delegates to electron/browser.cjs open(); returns text only.
const path = require("node:path");
const { readPublic } = require("./public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ url, maxChars = 20000 } = {}, ctx = {}) {
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  const page = await readPublic(url, ctx, (target, guard) =>
    browser.open(target, { ...guard, maxChars: Number(maxChars) || 20000 }),
  );
  return {
    ok: Boolean(page.ok),
    url: page.url || url,
    title: page.title || null,
    text: page.text || "",
    ...(page.error ? { error: page.error } : {}),
    ...(page.blocked ? { blocked: true } : {}),
  };
}

module.exports = { run };
