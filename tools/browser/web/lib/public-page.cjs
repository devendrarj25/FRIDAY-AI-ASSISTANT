// FRIDAY · tools/browser/web · lib/public-page
//
// A page's address comes from a sentence, a search result or a model, so these toolkits read the public web only: an
// address on this PC or the home network (a router's page, FRIDAY's own services) is refused, before the request and
// again when the page has redirected there.
const path = require("node:path");

const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const LOCAL = /on this PC or the local network/;
const OWNER_WAY = " Type the address in FRIDAY's Browser page to open it yourself.";

/** "example.com/page" -> "https://example.com/page"; an address with its own scheme stays as it is. */
function address(url) {
  const text = String(url || "").trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || !/^[^\s/:]+\.[^\s]+$/.test(text)
    ? text
    : `https://${text}`;
}

/** null when the address may be read, or the answer to give instead. */
async function refusal(url, ctx = {}) {
  const rt = (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const error = await rt.checkUrl(url);
  // A name that is not found is left to the request: behind a proxy this PC may not look names up itself.
  if (!error || /^Could not find /.test(error)) return null;
  return { ok: false, blocked: true, url, error: `${error}${LOCAL.test(error) ? OWNER_WAY : ""}` };
}

/** Runs `read(address)` and answers it only when both the address and the page it ended on are public. */
async function readPublic(url, ctx, read) {
  if (!String(url || "").trim()) return { ok: false, error: "A web address is required." };
  const target = address(url);
  const before = await refusal(target, ctx);
  if (before) return before;
  const rt = (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  // The browser checks every redirect with the same function, before it asks the address.
  const page = await read(target, { checkUrl: rt.checkUrl });
  const landed = page && page.url && /^https?:/i.test(page.url) ? String(page.url) : target;
  if (new URL(landed).host === new URL(target).host) return page;
  return (await refusal(landed, ctx)) || page;
}

module.exports = { address, refusal, readPublic };
