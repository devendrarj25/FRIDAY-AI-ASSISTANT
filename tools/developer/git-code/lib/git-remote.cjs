// FRIDAY · tools/developer/git-code · lib/git-remote (was tools/developer/git-remote)
//
// Spawn git remote -v via sandbox.runCommand. Read-only.
const path = require("node:path");
const ELECTRON = path.join(__dirname, "..", "..", "..", "..", "electron");

const fs = require("node:fs");
const contract = require(path.join(ELECTRON, "friday-contract.cjs"));
const sandbox = require(path.join(ELECTRON, "sandbox.cjs"));
const { READ, failed } = require("./say.cjs");

function repo(input = {}) {
  return input.root || contract.rootFromEnv() || contract.CHECKOUT_ROOT;
}

async function git(root, args, timeoutMs = 45000) {
  return sandbox.runCommand("git", args, root, timeoutMs);
}

async function run({ root } = {}) {
  const dir = repo({ root });
  const result = await git(dir, [...READ, "remote", "-v"]);
  if (!result.ok && result.code !== 0) return failed(result, dir, "git remote failed.");
  const output = String(result.output || "").trim();
  return { ok: true, cwd: dir, output, ...(output ? {} : { note: "No remote is set here." }) };
}

module.exports = { run };
