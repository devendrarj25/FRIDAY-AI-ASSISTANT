// FRIDAY · tools/developer/git-code · lib/git-log (was tools/developer/git-log)
//
// Spawn git log via sandbox.runCommand. Read-only.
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

async function run({ root, limit = 15 } = {}) {
  const dir = repo({ root });
  const n = Math.max(1, Math.min(50, Number(limit) || 15));
  const result = await git(dir, [
    ...READ,
    "log",
    "-n",
    String(n),
    "--pretty=format:%h%x09%ad%x09%s",
    "--date=short",
  ]);
  if (!result.ok && result.code !== 0) return failed(result, dir, "git log failed.");
  const commits = String(result.output || "")
    .split(/\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, date, ...rest] = line.split("\t");
      return { hash, date, subject: rest.join("\t") };
    });
  return {
    ok: true,
    cwd: dir,
    commits,
  };
}

module.exports = { run };
