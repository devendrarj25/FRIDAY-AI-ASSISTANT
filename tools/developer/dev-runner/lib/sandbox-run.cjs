// FRIDAY · tools/developer/dev-runner · lib/sandbox-run (was tools/developer/sandbox-run)
//
// Delegates to electron/skills.cjs invoke(sandbox.run).
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

async function run({ code, language = "node", allowNetwork = false, root, probe = false } = {}) {
  const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
  const dir = root || contract.rootFromEnv() || contract.CHECKOUT_ROOT;
  if (!code) return { ok: false, error: "Code is required." };
  if (probe) return { ok: true, probe: true, language, allowNetwork: Boolean(allowNetwork) };
  const skills = require(path.join(ELECTRON, "skills.cjs"));
  // This action has its own switch in Tools; the skill of the same work has another.
  return skills.invoke(
    dir,
    "sandbox.run",
    { code, language, allowNetwork },
    { allowDisabled: true },
  );
}

module.exports = { run };
