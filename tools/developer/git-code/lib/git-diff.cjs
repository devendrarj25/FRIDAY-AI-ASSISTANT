// FRIDAY · tools/developer/git-code · lib/git-diff (was tools/developer/git-diff)
//
// Spawn git diff via sandbox.runCommand. Read-only.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const sandbox = require(path.join(ELECTRON, "sandbox.cjs"));
const { READ, DIFF, cutNote, failed } = require("./say.cjs");

function repo(input = {}) {
  return input.root || contract.rootFromEnv() || contract.CHECKOUT_ROOT;
}

async function git(root, args, timeoutMs = 45000) {
  return sandbox.runCommand("git", args, root, timeoutMs);
}

async function run({ root, statOnly = false } = {}) {
  const dir = repo({ root });
  const args = [...READ, "diff", ...DIFF, ...(statOnly ? ["--stat"] : [])];
  const result = await git(dir, args);
  if (!result.ok && result.code !== 0) return failed(result, dir, "git diff failed.");
  const output = String(result.output || "").slice(0, 20000);
  return {
    ok: true,
    cwd: dir,
    output,
    ...(output.trim() ? cutNote(output) : { note: "Nothing has changed since the last commit." }),
  };
}

module.exports = { run };
