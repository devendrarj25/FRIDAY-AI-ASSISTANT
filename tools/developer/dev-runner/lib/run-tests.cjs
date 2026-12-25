// FRIDAY · tools/developer/dev-runner · lib/run-tests (was tools/developer/run-tests)
//
// npm test via electron/sandbox.cjs runCommand — same spawn as sandbox verify.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const sandbox = require(path.join(ELECTRON, "sandbox.cjs"));

function repo(input = {}) {
  return input.root || contract.rootFromEnv() || contract.CHECKOUT_ROOT;
}

async function git(root, args, timeoutMs = 45000) {
  return sandbox.runCommand("git", args, root, timeoutMs);
}

async function run({ root, extraArgs = ["--run"], probe = false } = {}) {
  const dir = repo({ root });
  let scripts = {};
  try {
    scripts = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).scripts || {};
  } catch {
    return { ok: false, error: "No package.json in this folder." };
  }
  if (probe) return { ok: true, probe: true, cwd: dir, script: scripts.test || null };
  if (!scripts.test) return { ok: false, error: "No npm test script in this folder." };
  const args = ["test", "--", ...[].concat(extraArgs || [])];
  const result = await sandbox.runCommand("npm", args, dir, 10 * 60 * 1000);
  return {
    ok: Boolean(result.ok),
    cwd: dir,
    code: result.code,
    output: String(result.output || "").slice(-8000),
    ...(result.ok ? {} : { error: "The tests did not pass; the output says which." }),
  };
}

module.exports = { run };
