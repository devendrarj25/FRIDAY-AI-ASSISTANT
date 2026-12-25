const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");
async function run() {
  try {
    const netStatus = require(path.join(ELECTRON, "net-status.cjs"));
    const seen = netStatus.snapshot();
    // Before the first check there is nothing to tell, so ask now instead of saying "online" unproven.
    const { changed: _changed, ...state } = seen.checkedAt ? seen : await netStatus.check();
    return { ok: true, ...state };
  } catch (error) {
    return { ok: false, error: String(error.message || error) };
  }
}
module.exports = { run };
