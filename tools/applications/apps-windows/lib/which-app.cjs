// FRIDAY · tools/applications/apps-windows · lib/which-app (was tools/applications/which-app)
//
// Delegates to electron/toolchain.cjs which(). Does not spawn the app.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ app } = {}) {
  if (!app) return { ok: false, error: "An application name is required." };
  const toolchain = require(path.join(ELECTRON, "toolchain.cjs"));
  const resolved = await toolchain.which(String(app));
  return resolved
    ? { ok: true, app: String(app), path: resolved }
    : { ok: false, app: String(app), path: null, error: `${app} was not found on this PC.` };
}

module.exports = { run };
