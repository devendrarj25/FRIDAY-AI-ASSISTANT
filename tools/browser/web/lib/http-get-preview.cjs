const path = require("node:path");
const { address } = require("./public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const MAX_BYTES = 2_000_000;

async function run({ url, maxChars = 2000 } = {}, ctx = {}) {
  if (!url) return { ok: false, error: "A URL is required." };
  const rt = (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  const started = Date.now();
  const got = await rt.fetchText(address(url), { timeoutMs: 20_000, maxBytes: MAX_BYTES });
  if (!got.ok) return { ok: false, status: got.status, error: got.error };
  const cap = Number(maxChars) || 2000;
  return {
    ok: true,
    status: got.status,
    url: got.url,
    ms: Date.now() - started,
    preview: got.text.slice(0, cap),
    ...(got.truncated || got.text.length > cap ? { truncated: true } : {}),
  };
}
module.exports = { run };
