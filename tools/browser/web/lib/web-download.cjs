// FRIDAY · tools/browser/web · lib/web-download (was tools/browser/web-download)
//
// Delegates to electron/browser.cjs download() + friday-contract root.
const fs = require("node:fs");
const path = require("node:path");
const { address, refusal } = require("./public-page.cjs");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

function workspaceRoot(input = {}) {
  const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
  return input.root || contract.rootFromEnv();
}

function needRoot(root) {
  if (root) return null;
  return {
    ok: false,
    error: "No FRIDAY folder is selected — choose the FRIDAY folder first.",
  };
}

/** The name to save under, never one that is taken: "a.pdf" beside another "a.pdf" becomes "a (2).pdf". */
function freeName(dir, url, name) {
  let last = "";
  try {
    last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
  } catch {
    last = "";
  }
  const clean = String(name || last || "download.bin")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(-150);
  const wanted = clean || "download.bin";
  const ext = path.extname(wanted);
  const stem = wanted.slice(0, wanted.length - ext.length);
  let free = wanted;
  for (let n = 2; fs.existsSync(path.join(dir, free)); n += 1) free = `${stem} (${n})${ext}`;
  return free;
}

async function run({ url, name, root } = {}, ctx = {}) {
  const dir = workspaceRoot({ root });
  const missing = needRoot(dir);
  if (missing) return missing;
  if (!url) return { ok: false, error: "A web address is required." };
  const target = address(url);
  const refused = await refusal(target, ctx);
  if (refused) return refused;
  const browser = require(path.join(ELECTRON, "browser.cjs"));
  const rt = (ctx && ctx.runtime) || require(path.join(ELECTRON, "toolkit-runtime.cjs"));
  return browser.download(target, {
    root: dir,
    checkUrl: rt.checkUrl,
    name: freeName(path.join(dir, "downloads"), target, name),
  });
}

module.exports = { run };
